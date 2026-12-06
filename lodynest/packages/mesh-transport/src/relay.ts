import crypto from 'node:crypto';
import type http from 'node:http';
import type tls from 'node:tls';
import type { Duplex } from 'node:stream';
import { EventEmitter } from 'node:events';
import {
  encodeCanonicalCbor,
  fromBase64Url,
  hkdfSha256,
  openAead,
  signDomainMessage,
  toBase64Url,
  verifyDomainMessage,
  type AeadBox,
  type DevicePublicKeyBundle,
  type DeviceSecretKeyBundle,
} from '../../mesh-core/src/index.ts';
import { MeshFrameLink, type MeshFrameEndpoint } from './framing.ts';
import {
  acceptWebSocketUpgrade,
  dialPinnedWebSocket,
  type MinimalWebSocket,
} from './ws-minimal.ts';
import type { PeerBundleResolver } from './direct-link.ts';

export const RELAY_AUTH_DOMAIN = 'lodynest-mesh/relay-auth/v1\0';
export const RELAY_TUNNEL_KEY_DOMAIN = 'lodynest-mesh/relay-tunnel-init/v1\0';
const MAX_TUNNEL_FRAMES = 1 << 30;
const MAX_SEEN_TUNNEL_INITS = 4096;

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

function extractRawX25519Pub(publicKey: crypto.KeyObject): Buffer {
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return spki.subarray(12);
}

function importRawX25519Pub(raw: Uint8Array): crypto.KeyObject {
  if (raw.byteLength !== 32) {
    throw new Error(`Invalid X25519 public key length: ${raw.byteLength}`);
  }
  return crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(raw)]),
    format: 'der',
    type: 'spki',
  });
}

function computeSeqNonce(baseIv12: Buffer, seq: number): Buffer {
  const nonce = Buffer.from(baseIv12);
  let v = BigInt(seq);
  for (let i = 11; i >= 4; i--) {
    nonce[i] = nonce[i]! ^ Number(v & 0xffn);
    v >>= 8n;
  }
  return nonce;
}

function sealDeterministicAesGcm(
  key32: Buffer,
  baseIv12: Buffer,
  seq: number,
  plaintext: Uint8Array,
  aad: Uint8Array
): AeadBox {
  const nonce = computeSeqNonce(baseIv12, seq);
  const cipher = crypto.createCipheriv('aes-256-gcm', key32, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg: 'aes-256-gcm',
    nonce: toBase64Url(nonce),
    ciphertext: toBase64Url(ct),
    tag: toBase64Url(tag),
  };
}

function extractServerCertSha256Hex(socket: Duplex, fallback?: () => string): string | null {
  const maybeTls = socket as tls.TLSSocket;
  if (typeof maybeTls.getCertificate === 'function') {
    try {
      const cert = maybeTls.getCertificate() as { raw?: Buffer } | null;
      if (cert && cert.raw && cert.raw.length > 0) {
        return crypto.createHash('sha256').update(cert.raw).digest('hex');
      }
    } catch {
      // Fall back below
    }
  }
  return fallback ? fallback() : null;
}

function safeSendText(ws: MinimalWebSocket, text: string): boolean {
  if (!ws.isOpen) return false;
  try {
    ws.sendText(text);
    return true;
  } catch {
    return false;
  }
}

export interface RelayQuotaConfig {
  maxConnections?: number;
  maxMessagesPerMinutePerDevice?: number;
  maxBytesPerMinutePerDevice?: number;
}

interface RelayDeviceConn {
  deviceId: string;
  ws: MinimalWebSocket;
  windowStartMs: number;
  windowMessages: number;
  windowBytes: number;
}

/**
 * Single-port `8787` (`/mesh/v1/relay`) authenticated blind E2EE relay server.
 *
 * - Only active devices verified against the Mesh Control State may connect.
 * - Enforces connection, message-rate, and byte-rate quotas (never an open proxy).
 * - Forwards ONLY opaque end-to-end encrypted tunnel payloads; never sees plaintext.
 */
export class MeshRelayServer extends EventEmitter {
  private readonly networkId: string;
  private readonly resolvePeerBundle: PeerBundleResolver;
  private readonly quotas: Required<RelayQuotaConfig>;
  private readonly getServerCertSha256Hex?: () => string;
  private readonly captureWireSamples: boolean;
  private readonly connections = new Map<string, RelayDeviceConn>();
  private readonly pendingAuthSockets = new Set<MinimalWebSocket>();
  private readonly observedCiphertextSamples: string[] = [];

  constructor(options: {
    networkId: string;
    resolvePeerBundle: PeerBundleResolver;
    quotas?: RelayQuotaConfig;
    getServerCertSha256Hex?: () => string;
    /** Test-only diagnostic capture of wire ciphertext; defaults to false to prevent memory retention. */
    captureWireSamples?: boolean;
  }) {
    super();
    this.networkId = options.networkId;
    this.resolvePeerBundle = options.resolvePeerBundle;
    this.getServerCertSha256Hex = options.getServerCertSha256Hex;
    this.captureWireSamples = options.captureWireSamples ?? false;
    this.quotas = {
      maxConnections: options.quotas?.maxConnections ?? 256,
      maxMessagesPerMinutePerDevice: options.quotas?.maxMessagesPerMinutePerDevice ?? 2_400,
      maxBytesPerMinutePerDevice: options.quotas?.maxBytesPerMinutePerDevice ?? 64 * 1024 * 1024,
    };
  }

  get connectedDeviceIds(): string[] {
    return [...this.connections.keys()];
  }

  /** Diagnostic hook used in tests to assert relayed traffic is strictly ciphertext. */
  getRecentRelayedWireSamples(): readonly string[] {
    return this.observedCiphertextSamples;
  }

  /** Immediately disconnects a revoked or suspended device from the relay. */
  disconnectDevice(deviceId: string, reason = 'revoked'): void {
    const conn = this.connections.get(deviceId);
    if (conn) {
      this.connections.delete(deviceId);
      conn.ws.close(4003, reason);
    }
  }

  closeAll(): void {
    for (const ws of this.pendingAuthSockets) {
      ws.close(1001, 'relay_shutdown');
    }
    this.pendingAuthSockets.clear();
    for (const conn of this.connections.values()) {
      conn.ws.close(1001, 'relay_shutdown');
    }
    this.connections.clear();
  }

  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.connections.size + this.pendingAuthSockets.size >= this.quotas.maxConnections) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const ws = acceptWebSocketUpgrade(req, socket, head);
    if (!ws) return;
    ws.on('error', () => {
      // Handled via close lifecycle
    });
    this.pendingAuthSockets.add(ws);

    const serverCertSha256Hex = extractServerCertSha256Hex(socket, this.getServerCertSha256Hex);
    const nonce = crypto.randomBytes(16).toString('hex');
    if (
      !safeSendText(
        ws,
        JSON.stringify({
          t: 'relay_challenge',
          networkId: this.networkId,
          nonce,
          channelBound: Boolean(serverCertSha256Hex),
        })
      )
    ) {
      this.pendingAuthSockets.delete(ws);
      ws.close(1006, 'challenge_send_failed');
      return;
    }

    let authedConn: RelayDeviceConn | null = null;
    const authTimer = setTimeout(() => {
      if (!authedConn) ws.close(4001, 'auth_timeout');
    }, 8_000);
    authTimer.unref();

    ws.on('message', (data: string | Buffer, isBinary: boolean) => {
      if (isBinary || typeof data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }

      if (!authedConn) {
        if (
          msg.t !== 'relay_auth' ||
          msg.networkId !== this.networkId ||
          typeof msg.deviceId !== 'string' ||
          typeof msg.signature !== 'string'
        ) {
          ws.close(4001, 'invalid_auth');
          return;
        }
        const bundle = this.resolvePeerBundle(msg.deviceId);
        if (!bundle) {
          ws.close(4003, 'device_not_authorized');
          return;
        }
        const body = encodeCanonicalCbor({
          deviceId: msg.deviceId,
          networkId: this.networkId,
          nonce,
          ...(serverCertSha256Hex ? { tlsCertSha256Hex: serverCertSha256Hex } : {}),
        });
        if (!verifyDomainMessage(RELAY_AUTH_DOMAIN, body, msg.signature, bundle.transportPk)) {
          ws.close(4001, 'bad_signature');
          return;
        }
        clearTimeout(authTimer);
        this.pendingAuthSockets.delete(ws);
        const existing = this.connections.get(msg.deviceId);
        if (existing) {
          existing.ws.close(4000, 'replaced');
        }
        authedConn = {
          deviceId: msg.deviceId,
          ws,
          windowStartMs: Date.now(),
          windowMessages: 0,
          windowBytes: 0,
        };
        this.connections.set(msg.deviceId, authedConn);
        safeSendText(ws, JSON.stringify({ t: 'relay_ready', deviceId: msg.deviceId }));
        this.emit('device_connected', msg.deviceId);
        return;
      }

      // Quota enforcement per device per minute
      const now = Date.now();
      if (now - authedConn.windowStartMs >= 60_000) {
        authedConn.windowStartMs = now;
        authedConn.windowMessages = 0;
        authedConn.windowBytes = 0;
      }
      authedConn.windowMessages += 1;
      authedConn.windowBytes += Buffer.byteLength(data, 'utf8');
      if (
        authedConn.windowMessages > this.quotas.maxMessagesPerMinutePerDevice ||
        authedConn.windowBytes > this.quotas.maxBytesPerMinutePerDevice
      ) {
        safeSendText(ws, JSON.stringify({ t: 'relay_error', code: 'quota_exceeded' }));
        return;
      }

      // Re-verify device is still active before forwarding
      if (!this.resolvePeerBundle(authedConn.deviceId)) {
        this.disconnectDevice(authedConn.deviceId, 'revoked');
        return;
      }

      if (msg.t === 'relay_send' && typeof msg.toDeviceId === 'string') {
        const target = this.connections.get(msg.toDeviceId);
        if (!target || !target.ws.isOpen) {
          safeSendText(
            ws,
            JSON.stringify({
              t: 'relay_unreachable',
              toDeviceId: msg.toDeviceId,
              tunnelId: msg.tunnelId,
            })
          );
          return;
        }
        const fwd = JSON.stringify({
          t: 'relay_deliver',
          fromDeviceId: authedConn.deviceId,
          tunnelId: msg.tunnelId,
          kind: msg.kind,
          payload: msg.payload,
        });
        if (this.captureWireSamples && this.observedCiphertextSamples.length < 32) {
          this.observedCiphertextSamples.push(fwd);
        }
        if (!safeSendText(target.ws, fwd)) {
          safeSendText(
            ws,
            JSON.stringify({
              t: 'relay_unreachable',
              toDeviceId: msg.toDeviceId,
              tunnelId: msg.tunnelId,
            })
          );
        }
      }
    });

    ws.once('close', () => {
      clearTimeout(authTimer);
      this.pendingAuthSockets.delete(ws);
      if (authedConn && this.connections.get(authedConn.deviceId) === authedConn) {
        this.connections.delete(authedConn.deviceId);
        this.emit('device_disconnected', authedConn.deviceId);
      }
    });
  }
}

interface E2eeTunnelState {
  tunnelKey: string;
  tunnelId: string;
  remoteDeviceId: string;
  sendKey: Buffer;
  recvKey: Buffer;
  sendBaseIv: Buffer;
  recvBaseIv: Buffer;
  sendSeq: number;
  recvSeq: number;
  link: MeshFrameLink;
  messageListeners: Set<(text: string) => void>;
  closeListeners: Set<() => void>;
  closed: boolean;
}

/**
 * Outbound client connection to a LodyNest `8787` WSS relay.
 * Multiplexes multiple end-to-end encrypted `MeshFrameLink` tunnels over one
 * outbound WebSocket connection to the relay.
 */
export class MeshRelayClient extends EventEmitter {
  readonly relayOrigin: string;
  private readonly networkId: string;
  private readonly localSecret: DeviceSecretKeyBundle;
  private readonly resolvePeerBundle: PeerBundleResolver;
  private readonly caCertPem?: string;
  private readonly allowSelfSignedPeer: boolean;
  private readonly autoReconnect: boolean;
  private ws: MinimalWebSocket | null = null;
  private closedManually = false;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private readonly tunnels = new Map<string, E2eeTunnelState>();
  private readonly seenInitKeys = new Set<string>();
  private readonly pendingInits = new Map<
    string,
    {
      remoteDeviceId: string;
      ephemeralPriv: crypto.KeyObject;
      ephemeralPubRaw: Buffer;
      resolve: (link: MeshFrameLink) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(options: {
    relayOrigin: string;
    networkId: string;
    localSecret: DeviceSecretKeyBundle;
    resolvePeerBundle: PeerBundleResolver;
    caCertPem?: string;
    allowSelfSignedPeer?: boolean;
    autoReconnect?: boolean;
  }) {
    super();
    this.relayOrigin = options.relayOrigin.replace(/\/+$/, '');
    this.networkId = options.networkId;
    this.localSecret = options.localSecret;
    this.resolvePeerBundle = options.resolvePeerBundle;
    this.caCertPem = options.caCertPem;
    this.allowSelfSignedPeer = options.allowSelfSignedPeer ?? false;
    this.autoReconnect = options.autoReconnect ?? false;
  }

  get isConnected(): boolean {
    return Boolean(this.ws && this.ws.isOpen);
  }

  async connect(timeoutMs = 8_000): Promise<void> {
    if (this.isConnected) return;
    this.closedManually = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = await dialPinnedWebSocket({
      url: `${this.relayOrigin}/mesh/v1/relay`,
      caCertPem: this.caCertPem,
      allowSelfSignedPeer: this.allowSelfSignedPeer,
      timeoutMs,
    });
    ws.on('error', () => {
      // Handled via close lifecycle
    });

    await new Promise<void>((resolve, reject) => {
      let authed = false;
      const timer = setTimeout(() => {
        if (!authed) {
          ws.close(4001, 'relay_auth_timeout');
          reject(new Error('Relay authentication timeout'));
        }
      }, timeoutMs);
      timer.unref();

      const onMsg = (data: string | Buffer, isBinary: boolean) => {
        if (isBinary || typeof data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!authed) {
          if (msg.t === 'relay_challenge' && typeof msg.nonce === 'string') {
            const tlsCertSha256Hex = ws.tlsPeerCertFingerprintHex;
            if (msg.channelBound === true && !tlsCertSha256Hex) {
              ws.close(4001, 'missing_tls_cert');
              return;
            }
            const body = encodeCanonicalCbor({
              deviceId: this.localSecret.deviceId,
              networkId: this.networkId,
              nonce: msg.nonce,
              ...(msg.channelBound !== false && tlsCertSha256Hex ? { tlsCertSha256Hex } : {}),
            });
            const signature = signDomainMessage(
              RELAY_AUTH_DOMAIN,
              body,
              this.localSecret.transportSkPkcs8
            );
            safeSendText(
              ws,
              JSON.stringify({
                t: 'relay_auth',
                networkId: this.networkId,
                deviceId: this.localSecret.deviceId,
                signature,
              })
            );
            return;
          }
          if (msg.t === 'relay_ready') {
            authed = true;
            this.reconnectAttempt = 0;
            clearTimeout(timer);
            this.ws = ws;
            this.startKeepalive(ws);
            resolve();
            return;
          }
          return;
        }
        this.handleRelayDeliver(msg);
      };

      ws.on('message', onMsg);
      ws.once('close', () => {
        clearTimeout(timer);
        if (!authed) {
          reject(new Error('Relay closed before authentication completed'));
        }
        if (this.ws === ws) {
          this.stopKeepalive();
          this.ws = null;
          this.closeAllTunnels();
          this.emit('close');
          if (this.autoReconnect && !this.closedManually) {
            this.scheduleReconnect();
          }
        }
      });
    });
  }

  private startKeepalive(ws: MinimalWebSocket): void {
    this.stopKeepalive();
    let awaitingPong = false;
    ws.on('pong', () => {
      awaitingPong = false;
    });
    this.keepaliveTimer = setInterval(() => {
      if (!ws.isOpen) return;
      if (awaitingPong) {
        ws.close(1006, 'relay_keepalive_timeout');
        return;
      }
      awaitingPong = true;
      try {
        ws.ping();
      } catch {
        ws.close(1006, 'relay_ping_failed');
      }
    }, 25_000);
    this.keepaliveTimer.unref();
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.closedManually) return;
    const delayMs = Math.min(30_000, 1_000 * Math.pow(2, Math.min(this.reconnectAttempt, 5)));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closedManually || this.isConnected) return;
      void this.connect().catch(() => {
        if (this.autoReconnect && !this.closedManually) {
          this.scheduleReconnect();
        }
      });
    }, delayMs);
    this.reconnectTimer.unref();
  }

  /**
   * Opens an end-to-end encrypted `MeshFrameLink` to `remoteDeviceId` over the
   * blind relay using mutually signed ephemeral X25519 ECDH.
   */
  async openTunnel(remoteDeviceId: string, timeoutMs = 8_000): Promise<MeshFrameLink> {
    if (!this.ws || !this.ws.isOpen) {
      await this.connect(timeoutMs);
    }
    const existing = [...this.tunnels.values()].find(
      (t) => t.remoteDeviceId === remoteDeviceId && !t.closed && t.link.isOpen
    );
    if (existing) return existing.link;

    const tunnelId = crypto.randomBytes(12).toString('hex');
    const eph = crypto.generateKeyPairSync('x25519');
    const ephPubRaw = extractRawX25519Pub(eph.publicKey);
    const sigBody = encodeCanonicalCbor({
      ephemeralX25519Pk: ephPubRaw,
      fromDeviceId: this.localSecret.deviceId,
      networkId: this.networkId,
      phase: 'init',
      toDeviceId: remoteDeviceId,
      tunnelId,
    });
    const signature = signDomainMessage(
      RELAY_TUNNEL_KEY_DOMAIN,
      sigBody,
      this.localSecret.transportSkPkcs8
    );

    return await new Promise<MeshFrameLink>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingInits.delete(tunnelId);
        reject(new Error(`Relay E2EE tunnel timeout to ${remoteDeviceId}`));
      }, timeoutMs);
      timer.unref();

      this.pendingInits.set(tunnelId, {
        remoteDeviceId,
        ephemeralPriv: eph.privateKey,
        ephemeralPubRaw: ephPubRaw,
        resolve,
        reject,
        timer,
      });

      if (
        !this.ws ||
        !safeSendText(
          this.ws,
          JSON.stringify({
            t: 'relay_send',
            toDeviceId: remoteDeviceId,
            tunnelId,
            kind: 'tunnel_init',
            payload: {
              ephemeralX25519Pk: toBase64Url(ephPubRaw),
              signature,
            },
          })
        )
      ) {
        clearTimeout(timer);
        this.pendingInits.delete(tunnelId);
        reject(new Error('Relay socket is not open'));
      }
    });
  }

  close(): void {
    this.closedManually = true;
    this.stopKeepalive();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeAllTunnels();
    this.ws?.close(1000, 'client_close');
    this.ws = null;
  }

  private closeAllTunnels(): void {
    for (const pending of this.pendingInits.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Relay connection closed'));
    }
    this.pendingInits.clear();
    for (const tunnel of this.tunnels.values()) {
      this.teardownTunnel(tunnel);
    }
    this.tunnels.clear();
  }

  private teardownTunnel(tunnel: E2eeTunnelState): void {
    if (tunnel.closed) return;
    tunnel.closed = true;
    this.tunnels.delete(tunnel.tunnelKey);
    for (const listener of tunnel.closeListeners) {
      try {
        listener();
      } catch {
        // Ignore
      }
    }
    tunnel.closeListeners.clear();
    tunnel.messageListeners.clear();
  }

  private createTunnelState(input: {
    tunnelId: string;
    remoteDeviceId: string;
    sharedSecret: Buffer;
    initiator: boolean;
  }): E2eeTunnelState {
    const salt = `${this.networkId}:${input.tunnelId}`;
    const keyI2R = hkdfSha256(input.sharedSecret, salt, 'lodynest-relay-i2r/v1', 32);
    const keyR2I = hkdfSha256(input.sharedSecret, salt, 'lodynest-relay-r2i/v1', 32);
    const ivI2R = hkdfSha256(input.sharedSecret, salt, 'lodynest-relay-iv-i2r/v1', 12);
    const ivR2I = hkdfSha256(input.sharedSecret, salt, 'lodynest-relay-iv-r2i/v1', 12);
    const tunnelKey = `${input.remoteDeviceId}:${input.tunnelId}`;

    const messageListeners = new Set<(text: string) => void>();
    const closeListeners = new Set<() => void>();

    const state: E2eeTunnelState = {
      tunnelKey,
      tunnelId: input.tunnelId,
      remoteDeviceId: input.remoteDeviceId,
      sendKey: input.initiator ? keyI2R : keyR2I,
      recvKey: input.initiator ? keyR2I : keyI2R,
      sendBaseIv: input.initiator ? ivI2R : ivR2I,
      recvBaseIv: input.initiator ? ivR2I : ivI2R,
      sendSeq: 0,
      recvSeq: 0,
      link: null as unknown as MeshFrameLink,
      messageListeners,
      closeListeners,
      closed: false,
    };

    const endpoint: MeshFrameEndpoint = {
      get isOpen() {
        return !state.closed;
      },
      send: (jsonText: string) => {
        if (state.closed || !this.ws || !this.ws.isOpen) {
          throw new Error('Relay tunnel closed');
        }
        if (state.sendSeq >= MAX_TUNNEL_FRAMES) {
          this.teardownTunnel(state);
          throw new Error('Relay tunnel frame limit reached; renegotiation required');
        }
        const seq = state.sendSeq++;
        const aad = encodeCanonicalCbor({
          from: this.localSecret.deviceId,
          networkId: this.networkId,
          seq,
          to: state.remoteDeviceId,
          tunnelId: state.tunnelId,
        });
        const box = sealDeterministicAesGcm(
          state.sendKey,
          state.sendBaseIv,
          seq,
          Buffer.from(jsonText, 'utf8'),
          aad
        );
        this.ws.sendText(
          JSON.stringify({
            t: 'relay_send',
            toDeviceId: state.remoteDeviceId,
            tunnelId: state.tunnelId,
            kind: 'tunnel_data',
            payload: { seq, box },
          })
        );
      },
      close: () => {
        if (!state.closed && this.ws?.isOpen) {
          safeSendText(
            this.ws,
            JSON.stringify({
              t: 'relay_send',
              toDeviceId: state.remoteDeviceId,
              tunnelId: state.tunnelId,
              kind: 'tunnel_close',
              payload: {},
            })
          );
        }
        this.teardownTunnel(state);
      },
      onMessage(listener) {
        messageListeners.add(listener);
        return () => messageListeners.delete(listener);
      },
      onClose(listener) {
        closeListeners.add(listener);
        return () => closeListeners.delete(listener);
      },
    };

    state.link = new MeshFrameLink({
      remoteDeviceId: input.remoteDeviceId,
      kind: 'relay',
      endpoint,
    });
    this.tunnels.set(tunnelKey, state);
    return state;
  }

  private handleRelayDeliver(msg: Record<string, unknown>): void {
    if (msg.t === 'relay_unreachable' && typeof msg.tunnelId === 'string') {
      const pending = this.pendingInits.get(msg.tunnelId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingInits.delete(msg.tunnelId);
        pending.reject(new Error(`Peer ${pending.remoteDeviceId} is not reachable on relay`));
      }
      return;
    }

    if (
      msg.t !== 'relay_deliver' ||
      typeof msg.fromDeviceId !== 'string' ||
      typeof msg.tunnelId !== 'string' ||
      typeof msg.kind !== 'string'
    ) {
      return;
    }

    const fromDeviceId = msg.fromDeviceId;
    const tunnelId = msg.tunnelId;
    const tunnelKey = `${fromDeviceId}:${tunnelId}`;
    const payload = (msg.payload ?? {}) as Record<string, unknown>;

    if (msg.kind === 'tunnel_init') {
      if (this.seenInitKeys.has(tunnelKey) || this.tunnels.has(tunnelKey)) {
        return; // Drop replayed or colliding tunnel_init
      }
      const peerBundle = this.resolvePeerBundle(fromDeviceId);
      if (
        !peerBundle ||
        typeof payload.ephemeralX25519Pk !== 'string' ||
        typeof payload.signature !== 'string'
      ) {
        return;
      }
      try {
        const remoteEphRaw = fromBase64Url(payload.ephemeralX25519Pk);
        const initBody = encodeCanonicalCbor({
          ephemeralX25519Pk: remoteEphRaw,
          fromDeviceId,
          networkId: this.networkId,
          phase: 'init',
          toDeviceId: this.localSecret.deviceId,
          tunnelId,
        });
        if (!verifyDomainMessage(RELAY_TUNNEL_KEY_DOMAIN, initBody, payload.signature, peerBundle.transportPk)) {
          return;
        }

        const localEph = crypto.generateKeyPairSync('x25519');
        const localEphRaw = extractRawX25519Pub(localEph.publicKey);
        const sharedSecret = crypto.diffieHellman({
          privateKey: localEph.privateKey,
          publicKey: importRawX25519Pub(remoteEphRaw),
        });
        const ackBody = encodeCanonicalCbor({
          ephemeralX25519Pk: localEphRaw,
          fromDeviceId: this.localSecret.deviceId,
          initiatorEphemeralX25519Pk: remoteEphRaw,
          networkId: this.networkId,
          phase: 'ack',
          toDeviceId: fromDeviceId,
          tunnelId,
        });
        const ackSig = signDomainMessage(
          RELAY_TUNNEL_KEY_DOMAIN,
          ackBody,
          this.localSecret.transportSkPkcs8
        );

        if (this.seenInitKeys.size >= MAX_SEEN_TUNNEL_INITS) {
          const oldest = this.seenInitKeys.values().next().value;
          if (oldest) this.seenInitKeys.delete(oldest);
        }
        this.seenInitKeys.add(tunnelKey);

        const tunnel = this.createTunnelState({
          tunnelId,
          remoteDeviceId: fromDeviceId,
          sharedSecret,
          initiator: false,
        });
        if (this.ws) {
          safeSendText(
            this.ws,
            JSON.stringify({
              t: 'relay_send',
              toDeviceId: fromDeviceId,
              tunnelId,
              kind: 'tunnel_ack',
              payload: {
                ephemeralX25519Pk: toBase64Url(localEphRaw),
                signature: ackSig,
              },
            })
          );
        }
        this.emit('tunnel', tunnel.link);
      } catch {
        // Drop malformed ephemeral key or decode failure safely without crashing
      }
      return;
    }

    if (msg.kind === 'tunnel_ack') {
      const pending = this.pendingInits.get(tunnelId);
      if (!pending || pending.remoteDeviceId !== fromDeviceId) return;
      const peerBundle = this.resolvePeerBundle(fromDeviceId);
      if (
        !peerBundle ||
        typeof payload.ephemeralX25519Pk !== 'string' ||
        typeof payload.signature !== 'string'
      ) {
        return;
      }
      try {
        const remoteEphRaw = fromBase64Url(payload.ephemeralX25519Pk);
        const ackBody = encodeCanonicalCbor({
          ephemeralX25519Pk: remoteEphRaw,
          fromDeviceId,
          initiatorEphemeralX25519Pk: pending.ephemeralPubRaw,
          networkId: this.networkId,
          phase: 'ack',
          toDeviceId: this.localSecret.deviceId,
          tunnelId,
        });
        if (!verifyDomainMessage(RELAY_TUNNEL_KEY_DOMAIN, ackBody, payload.signature, peerBundle.transportPk)) {
          clearTimeout(pending.timer);
          this.pendingInits.delete(tunnelId);
          pending.reject(new Error('Relay peer E2EE tunnel_ack signature invalid'));
          return;
        }
        const sharedSecret = crypto.diffieHellman({
          privateKey: pending.ephemeralPriv,
          publicKey: importRawX25519Pub(remoteEphRaw),
        });
        clearTimeout(pending.timer);
        this.pendingInits.delete(tunnelId);
        const tunnel = this.createTunnelState({
          tunnelId,
          remoteDeviceId: fromDeviceId,
          sharedSecret,
          initiator: true,
        });
        pending.resolve(tunnel.link);
      } catch (err) {
        clearTimeout(pending.timer);
        this.pendingInits.delete(tunnelId);
        pending.reject(err instanceof Error ? err : new Error(String(err)));
      }
      return;
    }

    if (msg.kind === 'tunnel_data') {
      const tunnel = this.tunnels.get(tunnelKey);
      if (!tunnel || tunnel.closed || tunnel.remoteDeviceId !== fromDeviceId) return;
      const seq = payload.seq;
      const box = payload.box as AeadBox | undefined;
      if (
        typeof seq !== 'number' ||
        !Number.isInteger(seq) ||
        seq < tunnel.recvSeq ||
        seq >= MAX_TUNNEL_FRAMES ||
        !box
      ) {
        return;
      }
      const aad = encodeCanonicalCbor({
        from: fromDeviceId,
        networkId: this.networkId,
        seq,
        to: this.localSecret.deviceId,
        tunnelId,
      });
      try {
        const expectedNonce = computeSeqNonce(tunnel.recvBaseIv, seq);
        const actualNonce = fromBase64Url(box.nonce);
        if (actualNonce.length !== 12 || !crypto.timingSafeEqual(actualNonce, expectedNonce)) {
          return;
        }
        const plain = openAead(tunnel.recvKey, box, aad).toString('utf8');
        tunnel.recvSeq = seq + 1;
        for (const listener of tunnel.messageListeners) {
          listener(plain);
        }
      } catch {
        // Drop tampered or replayed ciphertext frame
      }
      return;
    }

    if (msg.kind === 'tunnel_close') {
      const tunnel = this.tunnels.get(tunnelKey);
      if (tunnel && tunnel.remoteDeviceId === fromDeviceId) {
        this.teardownTunnel(tunnel);
      }
    }
  }
}
