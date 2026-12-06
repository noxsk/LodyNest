import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import {
  encodeCanonicalCbor,
  signDomainMessage,
  verifyDomainMessage,
  type DevicePublicKeyBundle,
  type DeviceSecretKeyBundle,
} from '../../mesh-core/src/index.ts';
import { MeshFrameLink, type MeshFrameEndpoint } from './framing.ts';
import {
  acceptWebSocketUpgrade,
  dialPinnedWebSocket,
  type MinimalWebSocket,
} from './ws-minimal.ts';

export const DIRECT_PEER_HANDSHAKE_DOMAIN = 'lodynest-mesh/direct-peer-auth/v1\0';

export type PeerBundleResolver = (deviceId: string) => DevicePublicKeyBundle | null;

function wrapWsAsEndpoint(
  ws: MinimalWebSocket,
  bufferedQueue?: { messages: string[]; detach: () => void }
): MeshFrameEndpoint {
  return {
    get isOpen() {
      return ws.isOpen;
    },
    send(text: string) {
      ws.sendText(text);
    },
    close(code?: number, reason?: string) {
      bufferedQueue?.detach();
      ws.close(code, reason);
    },
    onMessage(listener: (text: string) => void) {
      const handler = (data: string | Buffer, isBinary: boolean) => {
        if (!isBinary && typeof data === 'string') {
          listener(data);
        }
      };
      if (bufferedQueue) {
        const pending = bufferedQueue.messages.splice(0);
        bufferedQueue.detach();
        for (const text of pending) {
          listener(text);
        }
      }
      ws.on('message', handler);
      return () => {
        ws.off('message', handler);
      };
    },
    onClose(listener: () => void) {
      ws.once('close', listener);
      return () => {
        ws.off('close', listener);
      };
    },
  };
}

function buildHandshakeTranscript(input: {
  networkId: string;
  serverDeviceId: string;
  clientDeviceId: string;
  serverNonce: string;
  clientNonce: string;
  tlsCertSha256Hex: string;
  role: 'server' | 'client';
}): Uint8Array {
  return encodeCanonicalCbor({
    clientDeviceId: input.clientDeviceId,
    clientNonce: input.clientNonce,
    networkId: input.networkId,
    role: input.role,
    serverDeviceId: input.serverDeviceId,
    serverNonce: input.serverNonce,
    tlsCertSha256Hex: input.tlsCertSha256Hex,
  });
}

function waitForOneJsonMessage(
  ws: MinimalWebSocket,
  timeoutMs: number,
  captureSubsequent = false
): Promise<{
  message: Record<string, unknown>;
  bufferedQueue?: { messages: string[]; detach: () => void };
}> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        ws.off('message', onMsg);
        ws.off('close', onClose);
        reject(new Error('Direct peer handshake timeout'));
      }
    }, timeoutMs);
    timer.unref();

    const onMsg = (data: string | Buffer, isBinary: boolean) => {
      if (done) return;
      if (isBinary || typeof data !== 'string') return;
      done = true;
      clearTimeout(timer);
      ws.off('message', onMsg);
      ws.off('close', onClose);
      let bufferedQueue: { messages: string[]; detach: () => void } | undefined;
      if (captureSubsequent) {
        const messages: string[] = [];
        const queueHandler = (nextData: string | Buffer, nextIsBinary: boolean) => {
          if (!nextIsBinary && typeof nextData === 'string') {
            messages.push(nextData);
          }
        };
        ws.on('message', queueHandler);
        bufferedQueue = {
          messages,
          detach: () => ws.off('message', queueHandler),
        };
      }
      try {
        resolve({ message: JSON.parse(data) as Record<string, unknown>, bufferedQueue });
      } catch {
        bufferedQueue?.detach();
        reject(new Error('Invalid JSON during direct peer handshake'));
      }
    };
    const onClose = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.off('message', onMsg);
      reject(new Error('Direct peer socket closed during handshake'));
    };
    ws.on('message', onMsg);
    ws.once('close', onClose);
  });
}

export interface DirectPeerServerOptions {
  networkId: string;
  localSecret: DeviceSecretKeyBundle;
  /** SHA-256 hex of this server's TLS leaf certificate (binds auth to the exact TLS channel). */
  getServerCertSha256Hex: () => string;
  resolvePeerBundle: PeerBundleResolver;
  onPeerConnected: (link: MeshFrameLink) => void;
  handshakeTimeoutMs?: number;
}

/**
 * Handles inbound `/mesh/v1/peer` upgrades on port 8787, runs mutual Ed25519
 * `transportPk` challenge-response bound to the TLS leaf cert fingerprint, and
 * emits a symmetric full-duplex `MeshFrameLink` usable in both directions.
 */
export class MeshDirectPeerServer {
  private readonly options: DirectPeerServerOptions;

  constructor(options: DirectPeerServerOptions) {
    this.options = options;
  }

  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const ws = acceptWebSocketUpgrade(req, socket, head);
    if (!ws) return;
    ws.on('error', () => {
      // Handled via close lifecycle
    });
    void this.runServerHandshake(ws).catch(() => {
      ws.close(4001, 'auth_failed');
    });
  }

  private async runServerHandshake(ws: MinimalWebSocket): Promise<void> {
    const timeoutMs = this.options.handshakeTimeoutMs ?? 8_000;
    const serverNonce = crypto.randomBytes(16).toString('hex');
    const tlsCertSha256Hex = this.options.getServerCertSha256Hex();

    ws.sendText(
      JSON.stringify({
        t: 'peer_challenge',
        networkId: this.options.networkId,
        serverDeviceId: this.options.localSecret.deviceId,
        serverNonce,
      })
    );

    const { message: reply, bufferedQueue } = await waitForOneJsonMessage(ws, timeoutMs, true);
    if (
      reply.t !== 'peer_auth' ||
      reply.networkId !== this.options.networkId ||
      typeof reply.clientDeviceId !== 'string' ||
      typeof reply.clientNonce !== 'string' ||
      typeof reply.clientSignature !== 'string'
    ) {
      bufferedQueue?.detach();
      throw new Error('Malformed peer_auth');
    }

    const peerBundle = this.options.resolvePeerBundle(reply.clientDeviceId);
    if (!peerBundle) {
      bufferedQueue?.detach();
      throw new Error('Unknown or inactive peer device');
    }

    const clientTranscript = buildHandshakeTranscript({
      networkId: this.options.networkId,
      serverDeviceId: this.options.localSecret.deviceId,
      clientDeviceId: reply.clientDeviceId,
      serverNonce,
      clientNonce: reply.clientNonce,
      tlsCertSha256Hex,
      role: 'client',
    });

    if (
      !verifyDomainMessage(
        DIRECT_PEER_HANDSHAKE_DOMAIN,
        clientTranscript,
        reply.clientSignature,
        peerBundle.transportPk
      )
    ) {
      bufferedQueue?.detach();
      throw new Error('Peer client transport signature invalid');
    }

    const serverTranscript = buildHandshakeTranscript({
      networkId: this.options.networkId,
      serverDeviceId: this.options.localSecret.deviceId,
      clientDeviceId: reply.clientDeviceId,
      serverNonce,
      clientNonce: reply.clientNonce,
      tlsCertSha256Hex,
      role: 'server',
    });
    const serverSignature = signDomainMessage(
      DIRECT_PEER_HANDSHAKE_DOMAIN,
      serverTranscript,
      this.options.localSecret.transportSkPkcs8
    );

    // Attach MeshFrameLink & caller handler BEFORE emitting peer_ok so first post-handshake packet cannot race.
    const link = new MeshFrameLink({
      remoteDeviceId: reply.clientDeviceId,
      kind: 'direct',
      endpoint: wrapWsAsEndpoint(ws, bufferedQueue),
    });
    this.options.onPeerConnected(link);

    ws.sendText(
      JSON.stringify({
        t: 'peer_ok',
        serverDeviceId: this.options.localSecret.deviceId,
        serverSignature,
      })
    );
  }
}

export interface DialDirectPeerOptions {
  origin: string;
  networkId: string;
  expectedRemoteDeviceId: string;
  expectedRemoteBundle: DevicePublicKeyBundle;
  localSecret: DeviceSecretKeyBundle;
  /** Optional CA cert PEM if connecting via a CA-issued endpoint. */
  caCertPem?: string;
  timeoutMs?: number;
}

/**
 * Dials a reachable peer's `/mesh/v1/peer` endpoint over TLS 1.3 and completes
 * mutual Ed25519 `transportPk` authentication bound to the TLS leaf cert SHA-256.
 * Returns a symmetric full-duplex `MeshFrameLink` that allows BOTH sides to
 * initiate requests over this outbound connection.
 */
export async function dialDirectPeer(options: DialDirectPeerOptions): Promise<MeshFrameLink> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const cleanOrigin = options.origin.replace(/\/+$/, '');
  const ws = await dialPinnedWebSocket({
    url: `${cleanOrigin}/mesh/v1/peer`,
    caCertPem: options.caCertPem,
    allowSelfSignedPeer: !options.caCertPem,
    timeoutMs,
  });
  ws.on('error', () => {
    // Handled via close lifecycle
  });

  let pendingQueue: { messages: string[]; detach: () => void } | undefined;
  try {
    const tlsCertSha256Hex = ws.tlsPeerCertFingerprintHex;
    if (!tlsCertSha256Hex) {
      throw new Error('Missing TLS peer certificate fingerprint');
    }

    const { message: challenge } = await waitForOneJsonMessage(ws, timeoutMs, false);
    if (
      challenge.t !== 'peer_challenge' ||
      challenge.networkId !== options.networkId ||
      challenge.serverDeviceId !== options.expectedRemoteDeviceId ||
      typeof challenge.serverNonce !== 'string'
    ) {
      throw new Error('Unexpected peer_challenge or remote deviceId mismatch');
    }

    const clientNonce = crypto.randomBytes(16).toString('hex');
    const clientTranscript = buildHandshakeTranscript({
      networkId: options.networkId,
      serverDeviceId: options.expectedRemoteDeviceId,
      clientDeviceId: options.localSecret.deviceId,
      serverNonce: challenge.serverNonce,
      clientNonce,
      tlsCertSha256Hex,
      role: 'client',
    });
    const clientSignature = signDomainMessage(
      DIRECT_PEER_HANDSHAKE_DOMAIN,
      clientTranscript,
      options.localSecret.transportSkPkcs8
    );

    ws.sendText(
      JSON.stringify({
        t: 'peer_auth',
        networkId: options.networkId,
        clientDeviceId: options.localSecret.deviceId,
        clientNonce,
        clientSignature,
      })
    );

    const { message: confirm, bufferedQueue } = await waitForOneJsonMessage(ws, timeoutMs, true);
    pendingQueue = bufferedQueue;
    if (
      confirm.t !== 'peer_ok' ||
      confirm.serverDeviceId !== options.expectedRemoteDeviceId ||
      typeof confirm.serverSignature !== 'string'
    ) {
      throw new Error('Peer rejected direct authentication');
    }

    const serverTranscript = buildHandshakeTranscript({
      networkId: options.networkId,
      serverDeviceId: options.expectedRemoteDeviceId,
      clientDeviceId: options.localSecret.deviceId,
      serverNonce: challenge.serverNonce,
      clientNonce,
      tlsCertSha256Hex,
      role: 'server',
    });
    if (
      !verifyDomainMessage(
        DIRECT_PEER_HANDSHAKE_DOMAIN,
        serverTranscript,
        confirm.serverSignature,
        options.expectedRemoteBundle.transportPk
      )
    ) {
      throw new Error('Peer server transport signature verification failed (possible MITM)');
    }

    const q = pendingQueue;
    pendingQueue = undefined;
    return new MeshFrameLink({
      remoteDeviceId: options.expectedRemoteDeviceId,
      kind: 'direct',
      endpoint: wrapWsAsEndpoint(ws, q),
    });
  } catch (err) {
    pendingQueue?.detach();
    ws.close(4001, 'handshake_failed');
    throw err;
  }
}
