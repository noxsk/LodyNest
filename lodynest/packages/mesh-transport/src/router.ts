import dns from 'node:dns/promises';
import net from 'node:net';
import {
  type DevicePublicKeyBundle,
  type DeviceSecretKeyBundle,
  type MeshTransportPolicy,
} from '../../mesh-core/src/index.ts';
import { dialDirectPeer, type PeerBundleResolver } from './direct-link.ts';
import type { MeshFrameLink, MeshRpcRequestHandler } from './framing.ts';
import type { MeshRelayClient } from './relay.ts';

export type PeerCandidateKind = 'lan' | 'tailscale' | 'public';

export interface PeerEndpointCandidate {
  kind: PeerCandidateKind;
  origin: string;
}

function isPublicIpv4Parts(a: number, b: number, c: number, d: number): boolean {
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    !Number.isInteger(c) ||
    !Number.isInteger(d) ||
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return false;
  }
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT / Tailscale
  if (a === 169 && b === 254) return false; // Link-local / Cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // RFC1918
  if (a === 192 && b === 0 && c === 0) return false; // IETF protocol assignments
  if (a === 192 && b === 168) return false; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return false; // Benchmark / Fake-IP TUN
  if (a >= 224) return false; // Multicast & reserved
  return true;
}

function parseIpv6To128Bit(raw: string): bigint | null {
  let addr = raw.trim().toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);
  if (!addr) return null;

  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1 or 64:ff9b::169.254.169.254)
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4Part = addr.slice(lastColon + 1);
    if (!/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(v4Part)) {
      return null;
    }
    const octets = v4Part.split('.').map(Number);
    if (octets.some((o) => o > 255)) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };

  let groups: number[];
  if (halves.length === 2) {
    const left = parseGroups(halves[0]!);
    const right = parseGroups(halves[1]!);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const full = parseGroups(addr);
    if (!full || full.length !== 8) return null;
    groups = full;
  }

  let value = 0n;
  for (const g of groups) {
    value = (value << 16n) | BigInt(g);
  }
  return value;
}

function isPublicIpv6(raw: string): boolean {
  const val = parseIpv6To128Bit(raw);
  if (val === null) return false;
  // :: (unspecified) and ::1 (loopback)
  if (val === 0n || val === 1n) return false;
  const top8 = Number(val >> 120n);
  const top10 = Number(val >> 118n);
  const top16 = Number(val >> 112n);
  const top32 = Number(val >> 96n);
  const top96 = val >> 32n;

  if (top8 === 0xff) return false; // ff00::/8 Multicast
  if ((top8 & 0xfe) === 0xfc) return false; // fc00::/7 ULA
  if (top10 === 0x3fa) return false; // fe80::/10 Link-local
  if (top10 === 0x3fb) return false; // fec0::/10 Deprecated site-local
  if (top96 === 0n) return false; // ::/96 IPv4-compatible / reserved
  if (top96 === 0xffffn) {
    // ::ffff:0:0/96 IPv4-mapped
    const v4 = Number(val & 0xffffffffn);
    return isPublicIpv4Parts((v4 >>> 24) & 0xff, (v4 >>> 16) & 0xff, (v4 >>> 8) & 0xff, v4 & 0xff);
  }
  if (top96 === 0xffff00000000n) {
    // ::ffff:0:0:0/96 IPv4-translated
    const v4 = Number(val & 0xffffffffn);
    return isPublicIpv4Parts((v4 >>> 24) & 0xff, (v4 >>> 16) & 0xff, (v4 >>> 8) & 0xff, v4 & 0xff);
  }
  if (top96 === 0x0064ff9b0000000000000000n) {
    // 64:ff9b::/96 NAT64 well-known prefix
    const v4 = Number(val & 0xffffffffn);
    return isPublicIpv4Parts((v4 >>> 24) & 0xff, (v4 >>> 16) & 0xff, (v4 >>> 8) & 0xff, v4 & 0xff);
  }
  if (top32 === 0x0064ff9b && Number((val >> 80n) & 0xffffn) === 0x0001) {
    // 64:ff9b:1::/48 local-use NAT64
    return false;
  }
  if (top32 === 0x20010db8) return false; // Documentation
  if (top32 === 0x20010000) return false; // Teredo
  if (top16 === 0x2002) {
    // 6to4 embeds IPv4 in bits 16..47
    const v4 = Number((val >> 80n) & 0xffffffffn);
    return isPublicIpv4Parts((v4 >>> 24) & 0xff, (v4 >>> 16) & 0xff, (v4 >>> 8) & 0xff, v4 & 0xff);
  }
  if (top8 === 0x01 && Number((val >> 64n) & 0xffffffffffffffn) === 0) return false; // 100::/64 Discard
  return true;
}

/**
 * Strictly validates that a user-configured "public reachability probe" target
 * is NOT loopback, RFC1918 private, link-local / cloud metadata (`169.254.0.0/16`),
 * Tailscale CGNAT (`100.64.0.0/10`), fake-IP proxy TUN (`198.18.0.0/15`),
 * obfuscated numeric IPv4 (octal/hex/short), or IPv6 private/link-local/NAT64/mapped.
 */
export function isSafePublicProbeTarget(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean || clean.length > 253) return false;
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local')) {
    return false;
  }

  // Canonical dotted-quad IPv4 check (rejects leading zeros like 0177.0.0.1)
  if (/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(clean)) {
    const parts = clean.split('.').map(Number);
    return isPublicIpv4Parts(parts[0]!, parts[1]!, parts[2]!, parts[3]!);
  }

  // IPv6 check (handles full expanded, compressed, IPv4-mapped, NAT64, 6to4)
  if (clean.includes(':') || net.isIP(clean) === 6) {
    return isPublicIpv6(clean);
  }

  // Reject any obfuscated numeric/octal/hex/short IPv4 representations (e.g. 0177.0.0.1, 0x7f.0.0.1, 127.1, 2130706433)
  const labels = clean.split('.');
  if (labels.every((lbl) => /^(?:0x[0-9a-f]+|\d+)$/.test(lbl))) {
    return false;
  }

  // Hostname: block bare Tailscale MagicDNS / internal suffixes and require alphabetic TLD
  if (clean.endsWith('.ts.net') || clean.endsWith('.internal') || clean.endsWith('.home.arpa')) {
    return false;
  }
  const tld = labels[labels.length - 1] ?? '';
  if (!/^[a-z]{2,63}$|^xn--[a-z0-9-]{2,59}$/.test(tld)) {
    return false;
  }
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(clean);
}

/** Validates an `https://` candidate URL (for public/relay endpoints or discovery registration). */
export function isValidMeshEndpointUrl(raw: string, options?: { requirePublicHost?: boolean }): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return false;
    if (parsed.username || parsed.password) return false;
    if (options?.requirePublicHost) {
      return isSafePublicProbeTarget(parsed.hostname);
    }
    return true;
  } catch {
    return false;
  }
}

/** Performs DNS lookup and ensures EVERY resolved IP address is publicly routable (blocks DNS rebinding SSRF). */
export async function verifyPublicProbeHostResolvesSafely(host: string): Promise<boolean> {
  if (!isSafePublicProbeTarget(host)) return false;
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(clean) !== 0) return true;
  try {
    const records = await dns.lookup(clean, { all: true, verbatim: true });
    if (records.length === 0) return false;
    return records.every((rec) => isSafePublicProbeTarget(rec.address));
  } catch {
    return false;
  }
}

const CANDIDATE_PRIORITY: Record<PeerCandidateKind, number> = {
  lan: 1,
  tailscale: 2,
  public: 3,
};

export interface MeshPeerRouterOptions {
  networkId: string;
  localSecret: DeviceSecretKeyBundle;
  resolvePeerBundle: PeerBundleResolver;
  getPeerCandidates: (deviceId: string) => PeerEndpointCandidate[];
  getRelayClients: () => MeshRelayClient[];
  requestHandler?: MeshRpcRequestHandler;
  caCertPem?: string;
  dialTimeoutMs?: number;
}

/**
 * Multi-path Mesh peer router:
 * 1. Reuses any existing live duplex connection (direct or relay, including reverse inbound connections).
 * 2. When `transportPolicy === 'direct-or-relay'`, dials candidates in order: LAN -> Tailscale -> Public.
 * 3. Falls back to primary/standby WSS E2EE relays when direct paths fail or `transportPolicy === 'relay-only'`.
 * 4. Preserves the exact immutable `(requestId, signedEnvelope)` across path switches so target execution stays strictly idempotent.
 */
export class MeshPeerRouter {
  private readonly options: MeshPeerRouterOptions;
  private readonly directLinks = new Map<string, MeshFrameLink>();
  private readonly relayLinks = new Map<string, MeshFrameLink>();
  private readonly inflightDials = new Map<string, Promise<MeshFrameLink>>();
  private readonly topicListeners = new Map<string, Set<(remoteDeviceId: string, payload: unknown) => void>>();
  private readonly disconnectListeners = new Set<(remoteDeviceId: string) => void>();
  private requestHandler: MeshRpcRequestHandler | null;

  constructor(options: MeshPeerRouterOptions) {
    this.options = options;
    this.requestHandler = options.requestHandler ?? null;
  }

  setRequestHandler(handler: MeshRpcRequestHandler): void {
    this.requestHandler = handler;
    for (const link of this.directLinks.values()) link.setRequestHandler(handler);
    for (const link of this.relayLinks.values()) link.setRequestHandler(handler);
  }

  /** Subscribes to a MeshFrameLink event topic across all current and future peer links. */
  onPeerTopic(
    topic: string,
    listener: (remoteDeviceId: string, payload: unknown) => void
  ): () => void {
    let set = this.topicListeners.get(topic);
    if (!set) {
      set = new Set();
      this.topicListeners.set(topic, set);
    }
    set.add(listener);
    const unsubs: Array<() => void> = [];
    const dispatch = (remoteDeviceId: string, payload: unknown) => {
      if (this.topicListeners.get(topic)?.has(listener)) {
        listener(remoteDeviceId, payload);
      }
    };
    for (const link of this.directLinks.values()) {
      unsubs.push(link.onTopic(topic, (payload) => dispatch(link.remoteDeviceId, payload)));
    }
    for (const link of this.relayLinks.values()) {
      unsubs.push(link.onTopic(topic, (payload) => dispatch(link.remoteDeviceId, payload)));
    }
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.topicListeners.delete(topic);
      for (const u of unsubs) u();
    };
  }

  /** Subscribes to peer link disconnection events (fired when no active link remains for a peer). */
  onPeerDisconnected(listener: (remoteDeviceId: string) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  /** Emits a fire-and-forget event frame to an already-connected peer link (direct preferred, else relay). */
  emitToPeer(targetDeviceId: string, topic: string, payload: unknown): boolean {
    const direct = this.directLinks.get(targetDeviceId);
    if (direct?.isOpen) {
      try {
        direct.emitTopic(topic, payload);
        return true;
      } catch {
        // Fall through to relay
      }
    }
    const relay = this.relayLinks.get(targetDeviceId);
    if (relay?.isOpen) {
      try {
        relay.emitTopic(topic, payload);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  /** Registers an inbound direct or relay link so outbound requests reuse it immediately. */
  registerLink(link: MeshFrameLink): void {
    if (this.requestHandler) {
      link.setRequestHandler(this.requestHandler);
    }
    for (const [topic, listeners] of this.topicListeners) {
      for (const listener of listeners) {
        link.onTopic(topic, (payload) => {
          if (this.topicListeners.get(topic)?.has(listener)) {
            listener(link.remoteDeviceId, payload);
          }
        });
      }
    }
    const map = link.kind === 'direct' ? this.directLinks : this.relayLinks;
    const prev = map.get(link.remoteDeviceId);
    if (prev && prev !== link && prev.isOpen) {
      prev.close(1000, 'superseded');
    }
    map.set(link.remoteDeviceId, link);
    link.once('close', () => {
      if (map.get(link.remoteDeviceId) === link) {
        map.delete(link.remoteDeviceId);
        if (this.getActivePathKind(link.remoteDeviceId) === 'none') {
          for (const listener of this.disconnectListeners) {
            try {
              listener(link.remoteDeviceId);
            } catch {
              // Never allow listener errors to disrupt link cleanup
            }
          }
        }
      }
    });
  }

  disconnectPeer(deviceId: string, reason = 'disconnected'): void {
    const d = this.directLinks.get(deviceId);
    if (d) {
      this.directLinks.delete(deviceId);
      d.close(4003, reason);
    }
    const r = this.relayLinks.get(deviceId);
    if (r) {
      this.relayLinks.delete(deviceId);
      r.close(4003, reason);
    }
  }

  getActivePathKind(deviceId: string): 'direct' | 'relay' | 'none' {
    if (this.directLinks.get(deviceId)?.isOpen) return 'direct';
    if (this.relayLinks.get(deviceId)?.isOpen) return 'relay';
    return 'none';
  }

  async ensureLink(
    targetDeviceId: string,
    policy: MeshTransportPolicy = 'direct-or-relay'
  ): Promise<MeshFrameLink> {
    if (!this.options.resolvePeerBundle(targetDeviceId)) {
      throw new Error(`Peer ${targetDeviceId} not found or inactive in control state`);
    }
    if (policy === 'direct-or-relay') {
      const existingDirect = this.directLinks.get(targetDeviceId);
      if (existingDirect?.isOpen) return existingDirect;
    }
    const existingRelay = this.relayLinks.get(targetDeviceId);
    if (existingRelay?.isOpen) {
      if (policy === 'relay-only' || this.options.getPeerCandidates(targetDeviceId).length === 0) {
        return existingRelay;
      }
    }

    const inflightKey = `${targetDeviceId}:${policy}`;
    const inflight = this.inflightDials.get(inflightKey);
    if (inflight) return inflight;

    const promise = this.dialWithFallback(targetDeviceId, policy).finally(() => {
      this.inflightDials.delete(inflightKey);
    });
    this.inflightDials.set(inflightKey, promise);
    return promise;
  }

  /**
   * Sends a request with automatic failover from direct -> relay (or standby relay),
   * strictly preserving the exact same `requestId` and `signedEnvelope` across paths.
   */
  async sendRequest<T = unknown>(input: {
    targetDeviceId: string;
    method: string;
    params: unknown;
    requestId: string;
    signedEnvelope?: unknown;
    transportPolicy?: MeshTransportPolicy;
    timeoutMs?: number;
    onProgress?: (data: unknown, seq: number) => void;
  }): Promise<{ result: T; via: 'direct' | 'relay' }> {
    const policy = input.transportPolicy ?? 'direct-or-relay';
    const link = await this.ensureLink(input.targetDeviceId, policy);
    try {
      const result = await link.request<T>(input.method, input.params, {
        requestId: input.requestId,
        signedEnvelope: input.signedEnvelope,
        timeoutMs: input.timeoutMs,
        onProgress: input.onProgress,
      });
      return { result, via: link.kind };
    } catch (firstErr) {
      // If link broke mid-flight (direct -> relay OR primary relay -> backup relay),
      // fail over through deduplicated dialRelayOnly carrying the SAME requestId!
      if (!link.isOpen) {
        const relayLink = await this.ensureRelayLink(input.targetDeviceId);
        const result = await relayLink.request<T>(input.method, input.params, {
          requestId: input.requestId,
          signedEnvelope: input.signedEnvelope,
          timeoutMs: input.timeoutMs,
          onProgress: input.onProgress,
        });
        return { result, via: 'relay' };
      }
      throw firstErr;
    }
  }

  closeAll(): void {
    for (const link of this.directLinks.values()) link.close(1001, 'router_shutdown');
    for (const link of this.relayLinks.values()) link.close(1001, 'router_shutdown');
    this.directLinks.clear();
    this.relayLinks.clear();
  }

  private async dialWithFallback(
    targetDeviceId: string,
    policy: MeshTransportPolicy
  ): Promise<MeshFrameLink> {
    const peerBundle: DevicePublicKeyBundle | null = this.options.resolvePeerBundle(targetDeviceId);
    if (!peerBundle) {
      throw new Error(`Peer ${targetDeviceId} not found or inactive in control state`);
    }

    if (policy === 'direct-or-relay') {
      const candidates = [...this.options.getPeerCandidates(targetDeviceId)].sort(
        (a, b) => CANDIDATE_PRIORITY[a.kind] - CANDIDATE_PRIORITY[b.kind]
      );
      for (const candidate of candidates) {
        try {
          // Direct peer links authenticate via mutual channel-bound Ed25519 transportPk
          // signatures over the TLS leaf cert SHA-256, so peers with independent private CAs work seamlessly.
          const link = await dialDirectPeer({
            origin: candidate.origin,
            networkId: this.options.networkId,
            expectedRemoteDeviceId: targetDeviceId,
            expectedRemoteBundle: peerBundle,
            localSecret: this.options.localSecret,
            timeoutMs: this.options.dialTimeoutMs ?? 4_000,
          });
          this.registerLink(link);
          return link;
        } catch {
          // Try next direct candidate
        }
      }
    }

    return await this.ensureRelayLink(targetDeviceId);
  }

  private async ensureRelayLink(targetDeviceId: string): Promise<MeshFrameLink> {
    if (!this.options.resolvePeerBundle(targetDeviceId)) {
      throw new Error(`Peer ${targetDeviceId} not found or inactive in control state`);
    }
    const openRelay = this.relayLinks.get(targetDeviceId);
    if (openRelay?.isOpen) return openRelay;

    const inflightKey = `${targetDeviceId}:relay-only`;
    const inflight = this.inflightDials.get(inflightKey);
    if (inflight) return inflight;

    const promise = this.dialRelayOnly(targetDeviceId).finally(() => {
      this.inflightDials.delete(inflightKey);
    });
    this.inflightDials.set(inflightKey, promise);
    return promise;
  }

  private async dialRelayOnly(targetDeviceId: string): Promise<MeshFrameLink> {
    if (!this.options.resolvePeerBundle(targetDeviceId)) {
      throw new Error(`Peer ${targetDeviceId} not found or inactive in control state`);
    }
    const relays = this.options.getRelayClients();
    let lastErr: Error | null = null;
    for (const relay of relays) {
      try {
        const link = await relay.openTunnel(targetDeviceId, this.options.dialTimeoutMs ?? 6_000);
        this.registerLink(link);
        return link;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
    throw lastErr ?? new Error(`Peer ${targetDeviceId} is unreachable (no direct route or available relay)`);
  }
}
