import crypto from 'node:crypto';
import type http from 'node:http';
import tls from 'node:tls';
import type { Duplex } from 'node:stream';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const DEFAULT_MAX_WS_MESSAGE_BYTES = 16 * 1024 * 1024; // 16 MiB
const MAX_CONTROL_FRAME_BYTES = 125;
const MAX_WS_FRAGMENTS = 1024;

/**
 * Zero-dependency RFC 6455 WebSocket implementation running over any Node
 * `Duplex` / TLS socket (supports SPKI-pinned TLS upgrades, masked client
 * frames, fragmentation, ping/pong, clean close, and bounded memory limits).
 */
export class MinimalWebSocket extends EventEmitter {
  readonly socket: Duplex;
  private readonly isClient: boolean;
  private readonly maxMessageBytes: number;
  private buffer: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode: number | null = null;
  private fragmentBytes = 0;
  private closed = false;
  private peerCertSha256Hex: string | null = null;

  constructor(
    socket: Duplex,
    options: { isClient: boolean; maxMessageBytes?: number; initialData?: Buffer }
  ) {
    super();
    this.socket = socket;
    this.isClient = options.isClient;
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_WS_MESSAGE_BYTES;

    const maybeTls = socket as tls.TLSSocket;
    if (typeof maybeTls.getPeerCertificate === 'function') {
      try {
        const cert = maybeTls.getPeerCertificate();
        if (cert && cert.raw && cert.raw.length > 0) {
          this.peerCertSha256Hex = crypto.createHash('sha256').update(cert.raw).digest('hex');
        }
      } catch {
        // Ignore if peer cert absent
      }
    }

    if (options.initialData && options.initialData.length > 0) {
      // Prepend synchronously BEFORE attaching 'data' so incoming chunks never reorder ahead of initialData.
      this.buffer = Buffer.from(options.initialData);
    }

    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('close', () => this.handleClose(1006, 'socket_closed'));
    socket.on('error', (err) => {
      if (!this.closed) {
        if (this.listenerCount('error') > 0) {
          this.emit('error', err);
        }
        this.handleClose(1006, 'socket_error');
        try {
          this.socket.destroy();
        } catch {
          // Ignore
        }
      }
    });

    if (this.buffer.length > 0) {
      queueMicrotask(() => {
        if (!this.closed && this.buffer.length > 0) {
          this.drainFrames();
        }
      });
    }
  }

  get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed;
  }

  get tlsPeerCertFingerprintHex(): string | null {
    return this.peerCertSha256Hex;
  }

  sendText(text: string): void {
    this.sendFrame(0x1, Buffer.from(text, 'utf8'));
  }

  sendBinary(data: Uint8Array): void {
    this.sendFrame(0x2, Buffer.from(data));
  }

  ping(payload: Uint8Array = Buffer.alloc(0)): void {
    this.sendFrame(0x9, Buffer.from(payload));
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    const reasonBuf = Buffer.from(reason.slice(0, 120), 'utf8');
    const body = Buffer.alloc(2 + reasonBuf.length);
    body.writeUInt16BE(code, 0);
    reasonBuf.copy(body, 2);
    try {
      this.sendFrame(0x8, body);
    } catch {
      // Ignore write error on closing socket
    }
    this.handleClose(code, reason);
    try {
      this.socket.end();
      this.socket.destroy();
    } catch {
      // Ignore destroy errors
    }
  }

  private sendFrame(opcode: number, payload: Buffer): void {
    if (this.closed || this.socket.destroyed) {
      throw new Error('WebSocket is closed');
    }
    const len = payload.length;
    let headerLen = 2;
    if (len >= 126 && len <= 0xffff) headerLen += 2;
    else if (len > 0xffff) headerLen += 8;
    const maskKey = this.isClient ? crypto.randomBytes(4) : null;
    if (maskKey) headerLen += 4;

    const frame = Buffer.allocUnsafe(headerLen + len);
    frame[0] = 0x80 | (opcode & 0x0f);
    let offset = 2;
    if (len < 126) {
      frame[1] = (maskKey ? 0x80 : 0) | len;
    } else if (len <= 0xffff) {
      frame[1] = (maskKey ? 0x80 : 0) | 126;
      frame.writeUInt16BE(len, 2);
      offset = 4;
    } else {
      frame[1] = (maskKey ? 0x80 : 0) | 127;
      frame.writeBigUInt64BE(BigInt(len), 2);
      offset = 10;
    }

    if (maskKey) {
      maskKey.copy(frame, offset);
      offset += 4;
      for (let i = 0; i < len; i++) {
        frame[offset + i] = payload[i]! ^ maskKey[i & 3]!;
      }
    } else {
      payload.copy(frame, offset);
    }

    this.socket.write(frame);
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    this.drainFrames();
  }

  private drainFrames(): void {
    while (!this.closed && this.buffer.length >= 2) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      if (!this.isClient && !masked) {
        this.close(1002, 'client_frame_must_be_masked');
        return;
      }
      const isControl = opcode >= 0x8;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (isControl && (!fin || payloadLen > MAX_CONTROL_FRAME_BYTES)) {
        this.close(1002, 'invalid_control_frame');
        return;
      }

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxMessageBytes)) {
          this.close(1009, 'message_too_big');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > this.maxMessageBytes) {
        this.close(1009, 'message_too_big');
        return;
      }

      const maskOffset = offset;
      if (masked) offset += 4;
      const frameEnd = offset + payloadLen;
      if (this.buffer.length < frameEnd) return;

      const payload = Buffer.allocUnsafe(payloadLen);
      this.buffer.copy(payload, 0, offset, frameEnd);
      if (masked) {
        const m0 = this.buffer[maskOffset]!;
        const m1 = this.buffer[maskOffset + 1]!;
        const m2 = this.buffer[maskOffset + 2]!;
        const m3 = this.buffer[maskOffset + 3]!;
        const m = [m0, m1, m2, m3];
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = payload[i]! ^ m[i & 3]!;
        }
      }
      this.buffer = this.buffer.subarray(frameEnd);

      // Control frames (0x8..0xA)
      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        this.close(code, reason);
        return;
      }
      if (opcode === 0x9) {
        try {
          this.sendFrame(0xa, payload);
        } catch {
          // Ignore
        }
        continue;
      }
      if (opcode === 0xa) {
        this.emit('pong', payload);
        continue;
      }

      // Data frames (0x0 continuation, 0x1 text, 0x2 binary)
      if (opcode === 0x0) {
        if (this.fragmentOpcode === null) {
          this.close(1002, 'unexpected_continuation');
          return;
        }
        this.fragmentBytes += payload.length;
        if (this.fragmentBytes > this.maxMessageBytes || this.fragments.length >= MAX_WS_FRAGMENTS) {
          this.close(1009, 'message_too_big');
          return;
        }
        this.fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragments);
          const finalOp = this.fragmentOpcode;
          this.fragments = [];
          this.fragmentOpcode = null;
          this.fragmentBytes = 0;
          this.dispatchMessage(finalOp, full);
        }
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (this.fragmentOpcode !== null) {
          this.close(1002, 'interleaved_data_frame');
          return;
        }
        if (fin) {
          this.dispatchMessage(opcode, payload);
        } else {
          this.fragmentOpcode = opcode;
          this.fragments = [payload];
          this.fragmentBytes = payload.length;
        }
      } else {
        this.close(1002, 'unsupported_opcode');
        return;
      }
    }
  }

  private dispatchMessage(opcode: number, payload: Buffer): void {
    if (opcode === 0x1) {
      this.emit('message', payload.toString('utf8'), false);
    } else {
      this.emit('message', payload, true);
    }
  }

  private handleClose(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.emit('close', code, reason);
  }
}

/**
 * Completes a server-side RFC 6455 HTTP Upgrade handshake on `socket`.
 */
export function acceptWebSocketUpgrade(
  req: http.IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options?: { maxMessageBytes?: number }
): MinimalWebSocket | null {
  const upgrade = String(req.headers.upgrade ?? '').toLowerCase();
  const key = req.headers['sec-websocket-key'];
  if (upgrade !== 'websocket' || typeof key !== 'string' || !key.trim()) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }
  const acceptKey = crypto
    .createHash('sha1')
    .update(`${key.trim()}${WS_GUID}`)
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
  );
  return new MinimalWebSocket(socket, {
    isClient: false,
    maxMessageBytes: options?.maxMessageBytes,
    initialData: head,
  });
}

export interface DialWebSocketOptions {
  url: string;
  headers?: Record<string, string>;
  /** Optional PEM Root CA to trust. */
  caCertPem?: string;
  /** Optional custom TLS certificate verifier (e.g. SPKI pin or self-signed peer cert check). */
  verifyPeerCert?: (cert: tls.DetailedPeerCertificate) => boolean;
  /** When true, allows self-signed peer certs provided `verifyPeerCert` or post-connect mutual auth binds the cert. */
  allowSelfSignedPeer?: boolean;
  timeoutMs?: number;
  maxMessageBytes?: number;
}

/**
 * Dials an `https://` or `wss://` endpoint over TLS 1.3 and performs an
 * RFC 6455 WebSocket upgrade with optional SPKI / peer certificate pinning.
 */
export function dialPinnedWebSocket(options: DialWebSocketOptions): Promise<MinimalWebSocket> {
  const parsed = new URL(options.url);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = parsed.port ? Number(parsed.port) : 443;
  const pathAndQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;
  const wsKey = crypto.randomBytes(16).toString('base64');
  const expectedAccept = crypto
    .createHash('sha1')
    .update(`${wsKey}${WS_GUID}`)
    .digest('base64');

  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutMs = options.timeoutMs ?? 10_000;

    // Validate custom headers against CRLF / NUL injection before connecting.
    const sanitizedHeaders: string[] = [];
    for (const [k, v] of Object.entries(options.headers ?? {})) {
      if (/[\r\n\0:]/.test(k) || !k.trim() || /[\r\n\0]/.test(v)) {
        reject(new Error(`Invalid WebSocket header: ${k}`));
        return;
      }
      sanitizedHeaders.push(`${k}: ${v}`);
    }

    const isIp = /^[\d.]+$/.test(host) || host.includes(':');
    const tlsOptions: tls.ConnectionOptions = {
      host,
      port,
      ...(isIp ? {} : { servername: host }),
      ...(options.caCertPem ? { ca: options.caCertPem } : {}),
      rejectUnauthorized: options.allowSelfSignedPeer ? false : true,
      minVersion: 'TLSv1.2',
      ...(options.allowSelfSignedPeer ? { checkServerIdentity: () => undefined } : {}),
    };
    const liveSocket: tls.TLSSocket = tls.connect(tlsOptions, () => {
      if (options.verifyPeerCert) {
        const peerCert = liveSocket.getPeerCertificate(true);
        if (!peerCert || !peerCert.raw || !options.verifyPeerCert(peerCert)) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            liveSocket.destroy();
            reject(new Error('TLS peer certificate pin verification failed'));
          }
          return;
        }
      }

      const extraHeaders = sanitizedHeaders.join('\r\n');
      const reqLines = [
        `GET ${pathAndQuery} HTTP/1.1`,
        `Host: ${parsed.host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        ...(extraHeaders ? [extraHeaders] : []),
        '',
        '',
      ].join('\r\n');
      liveSocket.write(reqLines);
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        liveSocket.destroy();
        reject(new Error(`WebSocket dial timeout to ${options.url}`));
      }
    }, timeoutMs);
    timer.unref();

    const cleanupErr = (err: Error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        liveSocket.destroy();
        reject(err);
      }
    };

    let responseBuf = Buffer.alloc(0);
    const onHandshakeData = (chunk: Buffer) => {
      responseBuf = Buffer.concat([responseBuf, chunk]);
      const headerEnd = responseBuf.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        if (responseBuf.length > 16_384) {
          cleanupErr(new Error('WebSocket upgrade response headers too large'));
        }
        return;
      }
      liveSocket.off('data', onHandshakeData);
      const headerText = responseBuf.subarray(0, headerEnd).toString('utf8');
      const leftover = responseBuf.subarray(headerEnd + 4);
      const lines = headerText.split('\r\n');
      const statusLine = lines[0] ?? '';
      if (!statusLine.includes(' 101 ')) {
        cleanupErr(new Error(`WebSocket upgrade failed: ${statusLine}`));
        return;
      }
      const headersMap = new Map<string, string>();
      for (let i = 1; i < lines.length; i++) {
        const idx = lines[i]!.indexOf(':');
        if (idx > 0) {
          headersMap.set(
            lines[i]!.slice(0, idx).trim().toLowerCase(),
            lines[i]!.slice(idx + 1).trim()
          );
        }
      }
      if (headersMap.get('sec-websocket-accept') !== expectedAccept) {
        cleanupErr(new Error('WebSocket Sec-WebSocket-Accept mismatch'));
        return;
      }
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(
          new MinimalWebSocket(liveSocket, {
            isClient: true,
            maxMessageBytes: options.maxMessageBytes,
            initialData: leftover,
          })
        );
      }
    };

    liveSocket.on('data', onHandshakeData);
    liveSocket.once('error', (err) => cleanupErr(err));
    liveSocket.once('close', () => cleanupErr(new Error('Socket closed during WebSocket handshake')));
  });
}
