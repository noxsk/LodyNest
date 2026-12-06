import net from 'node:net';
import os from 'node:os';
import { isSafePublicProbeTarget, type PeerCandidateKind, type PeerEndpointCandidate } from './router.ts';

export type MeshInboundAddressScope = 'loopback' | 'lan' | 'tailscale' | 'public' | 'unknown';

/**
 * Per-device Mesh connection address and inbound access policy.
 *
 * Security default:
 * - Only LAN addresses are advertised and only LAN (plus loopback) inbound
 *   connections are permitted (`allowLan: true, allowTailscale: false, allowPublic: false`).
 * - Tailscale and Public internet access each require explicitly enabling the
 *   scope AND configuring this device's Tailscale / Public domain or IP.
 */
export interface MeshConnectionAddressConfig {
  /** Allow LAN inbound connections and advertise LAN addresses (default: true). */
  allowLan: boolean;
  /** Optional manual LAN IP or local hostname override (empty = auto-detect LAN IPv4s). */
  lanAddress?: string;
  /** Allow Tailscale inbound connections and advertise `tailscaleAddress` (default: false). */
  allowTailscale: boolean;
  /** Explicit Tailscale IPv4 (`100.64.0.0/10`), IPv6 (`fd7a:115c:a1e0::/48`), or MagicDNS domain (optional `:port`). */
  tailscaleAddress?: string;
  /** Allow Public inbound connections and advertise `publicAddress` (default: false). */
  allowPublic: boolean;
  /** Explicit Public domain or Public IPv4/IPv6 (optional `:port`). */
  publicAddress?: string;
}

export const DEFAULT_MESH_CONNECTION_ADDRESSES: Readonly<MeshConnectionAddressConfig> = Object.freeze({
  allowLan: true,
  allowTailscale: false,
  allowPublic: false,
});

export interface NormalizedMeshAddress {
  host: string;
  port: number;
  origin: string;
  normalizedInput: string;
  isIp: boolean;
}

export interface ResolvedMeshConnectionEndpoint {
  kind: PeerCandidateKind;
  origin: string;
  host: string;
  port: number;
  source: 'auto' | 'manual';
}

export interface ResolvedMeshConnectionPlan {
  config: MeshConnectionAddressConfig;
  endpoints: ResolvedMeshConnectionEndpoint[];
  origins: string[];
  candidates: PeerEndpointCandidate[];
  sanIps: string[];
  sanDns: string[];
  mdnsHost: string;
  allowedInboundScopes: {
    lan: boolean;
    tailscale: boolean;
    public: boolean;
  };
}

function parseIpv4Parts(ip: string): [number, number, number, number] | null {
  if (!/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(ip)) {
    return null;
  }
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

function parseIpv6To128Bit(raw: string): bigint | null {
  let addr = raw.trim().toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);
  if (!addr) return null;

  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Parts(addr.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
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

function classifyIpv4Parts(a: number, b: number, c: number, _d: number): MeshInboundAddressScope {
  if (a === 127) return 'loopback';
  if (a === 100 && b >= 64 && b <= 127) return 'tailscale';
  if (a === 10) return 'lan';
  if (a === 172 && b >= 16 && b <= 31) return 'lan';
  if (a === 192 && b === 168) return 'lan';
  if (a === 0 || (a === 169 && b === 254) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224) {
    return 'unknown';
  }
  return 'public';
}

/**
 * Classifies an IPv4, IPv6, or IPv4-mapped IPv6 (`::ffff:x.x.x.x`) remote socket
 * address into `loopback`, `lan`, `tailscale`, `public`, or `unknown`.
 */
export function classifyRemoteIpScope(rawIp: string | undefined | null): MeshInboundAddressScope {
  if (!rawIp || typeof rawIp !== 'string') return 'unknown';
  let clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (!clean) return 'unknown';

  const v4 = parseIpv4Parts(clean);
  if (v4) {
    return classifyIpv4Parts(v4[0], v4[1], v4[2], v4[3]);
  }

  if (clean.includes(':')) {
    const val = parseIpv6To128Bit(clean);
    if (val === null) return 'unknown';
    if (val === 0n) return 'unknown';
    if (val === 1n) return 'loopback';

    const top96 = val >> 32n;
    if (top96 === 0xffffn || top96 === 0xffff00000000n || top96 === 0x0064ff9b0000000000000000n) {
      const mapped = Number(val & 0xffffffffn);
      return classifyIpv4Parts(
        (mapped >>> 24) & 0xff,
        (mapped >>> 16) & 0xff,
        (mapped >>> 8) & 0xff,
        mapped & 0xff
      );
    }

    // Tailscale IPv6 ULA prefix: fd7a:115c:a1e0::/48
    const top48 = val >> 80n;
    if (top48 === 0xfd7a115ca1e0n) {
      return 'tailscale';
    }

    const top8 = Number(val >> 120n);
    const top10 = Number(val >> 118n);
    const top32 = Number(val >> 96n);

    if (top8 === 0xff) return 'unknown'; // Multicast
    if ((top8 & 0xfe) === 0xfc) return 'lan'; // fc00::/7 ULA (excluding Tailscale above)
    if (top10 === 0x3fa) return 'lan'; // fe80::/10 Link-local
    if (top10 === 0x3fb) return 'lan'; // fec0::/10 Deprecated site-local
    if (top96 === 0n) return 'unknown'; // ::/96 reserved
    if (top32 === 0x20010db8 || top32 === 0x20010000) return 'unknown'; // Documentation / Teredo
    if (top32 === 0x0064ff9b && Number((val >> 80n) & 0xffffn) === 0x0001) return 'unknown';
    return 'public';
  }

  return 'unknown';
}

export function isTailscaleIpHost(host: string): boolean {
  return classifyRemoteIpScope(host) === 'tailscale';
}

export function isLanIpHost(host: string): boolean {
  return classifyRemoteIpScope(host) === 'lan';
}

function isValidDnsDomain(host: string): boolean {
  if (!host || host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  // Reject all-numeric / obfuscated IP forms (e.g. 0177.0.0.1, 127.1, 0x7f.0.0.1)
  if (labels.every((lbl) => /^(?:0x[0-9a-f]+|\d+)$/.test(lbl))) return false;
  const tld = labels[labels.length - 1] ?? '';
  if (!/^[a-z]{2,63}$|^xn--[a-z0-9-]{2,59}$/.test(tld)) return false;
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host);
}

function isValidLocalLanHostname(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host.endsWith('.ts.net')) return false;
  // Reject bare numeric/IP-like strings
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+))*$/.test(host)) return false;
  if (host.includes(':')) return false;
  // Allow single-label hostname (e.g. "mac-studio") or local suffixes (.local, .lan, .home.arpa, .internal)
  if (!host.includes('.')) {
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host);
  }
  if (
    host.endsWith('.local') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa') ||
    host.endsWith('.internal')
  ) {
    return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host);
  }
  return false;
}

export function isValidLanAddressHost(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return false;
  if (isLanIpHost(clean)) return true;
  if (net.isIP(clean) !== 0 || clean.includes(':')) return false;
  return isValidLocalLanHostname(clean);
}

/**
 * Validates a Tailscale host:
 * - Tailscale IPv4 (`100.64.0.0/10`) or IPv6 (`fd7a:115c:a1e0::/48`)
 * - Tailscale MagicDNS (`*.ts.net`) or custom Headscale MagicDNS domain
 * Rejects bare non-Tailscale IPs (LAN/Public/Loopback/Metadata) and `.local`/`localhost`.
 */
export function isValidTailscaleAddressHost(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean || clean.length > 253) return false;
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local')) {
    return false;
  }
  if (isTailscaleIpHost(clean)) return true;
  if (net.isIP(clean) !== 0 || clean.includes(':')) return false;
  return isValidDnsDomain(clean);
}

/**
 * Parses and normalizes a user-provided address (`host`, `host:port`, `[ipv6]:port`,
 * `https://host`, `https://host:port`) into a canonical `https://` origin.
 */
export function normalizeMeshAddressInput(raw: string, defaultPort: number): NormalizedMeshAddress {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Mesh address cannot be empty');
  }
  if (/\s/.test(trimmed)) {
    throw new Error(`Invalid Mesh address "${trimmed}": whitespace is not allowed`);
  }

  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  let urlInput: string;
  if (hasScheme) {
    if (!/^https:\/\//i.test(trimmed)) {
      throw new Error(`Invalid Mesh address "${trimmed}": only https:// or bare host/IP is supported`);
    }
    urlInput = trimmed;
  } else {
    // Handle bare IPv6 without brackets (e.g. "fd7a:115c:a1e0::1")
    const looksLikeBareIpv6 =
      !trimmed.startsWith('[') && trimmed.indexOf(':') !== trimmed.lastIndexOf(':');
    urlInput = looksLikeBareIpv6 ? `https://[${trimmed}]` : `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(urlInput);
  } catch {
    throw new Error(`Invalid Mesh address "${trimmed}"`);
  }

  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new Error(`Invalid Mesh address "${trimmed}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Invalid Mesh address "${trimmed}": credentials are not allowed`);
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error(`Invalid Mesh address "${trimmed}": path, query, and hash are not allowed`);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let port: number;
  if (parsed.port) {
    port = Number(parsed.port);
  } else if (hasScheme) {
    // Explicit `https://host` without port means standard HTTPS port 443.
    port = 443;
  } else {
    port = defaultPort;
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port in Mesh address "${trimmed}"`);
  }

  const isIp = net.isIP(host) !== 0;
  const formattedHost = isIp && host.includes(':') ? `[${host}]` : host;
  const origin = port === 443 ? `https://${formattedHost}` : `https://${formattedHost}:${port}`;
  const normalizedInput =
    !hasScheme && port === defaultPort
      ? formattedHost
      : port === 443 && hasScheme
        ? `https://${formattedHost}`
        : `${formattedHost}:${port}`;

  return { host, port, origin, normalizedInput, isIp };
}

/**
 * Validates and normalizes a device's `MeshConnectionAddressConfig`.
 * Enforces:
 * - Tailscale cannot be enabled without a valid Tailscale IP or MagicDNS domain.
 * - Public cannot be enabled without a valid Public domain or Public IP (SSRF-safe).
 * - Optional LAN manual address must be a LAN IP or local hostname.
 * - At least one inbound/advertised scope must be enabled.
 */
export function validateMeshConnectionAddressConfig(
  input: Partial<MeshConnectionAddressConfig> | undefined | null,
  defaultPort: number
): MeshConnectionAddressConfig {
  const allowLan = input?.allowLan !== undefined ? input.allowLan === true : true;
  const allowTailscale = input?.allowTailscale === true;
  const allowPublic = input?.allowPublic === true;

  const rawLan = typeof input?.lanAddress === 'string' ? input.lanAddress.trim() : '';
  const rawTailscale = typeof input?.tailscaleAddress === 'string' ? input.tailscaleAddress.trim() : '';
  const rawPublic = typeof input?.publicAddress === 'string' ? input.publicAddress.trim() : '';

  let lanAddress: string | undefined;
  if (rawLan) {
    const norm = normalizeMeshAddressInput(rawLan, defaultPort);
    if (!isValidLanAddressHost(norm.host)) {
      throw new Error(
        `Invalid LAN address "${rawLan}": must be a private LAN IP (e.g. 192.168.x.x, 10.x.x.x) or local hostname`
      );
    }
    lanAddress = rawLan;
  }

  let tailscaleAddress: string | undefined;
  if (rawTailscale) {
    const norm = normalizeMeshAddressInput(rawTailscale, defaultPort);
    if (!isValidTailscaleAddressHost(norm.host)) {
      throw new Error(
        `Invalid Tailscale address "${rawTailscale}": must be a Tailscale IP (100.64.0.0/10 or fd7a:115c:a1e0::/48) or MagicDNS domain`
      );
    }
    tailscaleAddress = rawTailscale;
  } else if (allowTailscale) {
    throw new Error('Tailscale access requires setting this device’s Tailscale IP or MagicDNS domain');
  }

  let publicAddress: string | undefined;
  if (rawPublic) {
    const norm = normalizeMeshAddressInput(rawPublic, defaultPort);
    if (!isSafePublicProbeTarget(norm.host)) {
      throw new Error(
        `Invalid Public address "${rawPublic}": must be a publicly routable domain or public IP (private, loopback, Tailscale, and link-local addresses are rejected)`
      );
    }
    publicAddress = rawPublic;
  } else if (allowPublic) {
    throw new Error('Public access requires setting this device’s public domain or public IP');
  }

  if (!allowLan && !allowTailscale && !allowPublic) {
    throw new Error('At least one connection scope (LAN, Tailscale, or Public) must be enabled');
  }

  return {
    allowLan,
    ...(lanAddress ? { lanAddress } : {}),
    allowTailscale,
    ...(tailscaleAddress ? { tailscaleAddress } : {}),
    allowPublic,
    ...(publicAddress ? { publicAddress } : {}),
  };
}

/**
 * Safely sanitizes a persisted config (falling back to strict LAN-only defaults if corrupted).
 */
export function normalizePersistedConnectionAddressConfig(
  raw: Partial<MeshConnectionAddressConfig> | undefined | null,
  defaultPort: number
): MeshConnectionAddressConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_MESH_CONNECTION_ADDRESSES };
  }
  const allowLan = raw.allowLan !== undefined ? raw.allowLan === true : true;
  let lanAddress: string | undefined;
  if (typeof raw.lanAddress === 'string' && raw.lanAddress.trim()) {
    try {
      const norm = normalizeMeshAddressInput(raw.lanAddress, defaultPort);
      if (isValidLanAddressHost(norm.host)) lanAddress = raw.lanAddress.trim();
    } catch {
      // Drop invalid persisted LAN override
    }
  }

  let tailscaleAddress: string | undefined;
  if (typeof raw.tailscaleAddress === 'string' && raw.tailscaleAddress.trim()) {
    try {
      const norm = normalizeMeshAddressInput(raw.tailscaleAddress, defaultPort);
      if (isValidTailscaleAddressHost(norm.host)) tailscaleAddress = raw.tailscaleAddress.trim();
    } catch {
      // Drop invalid persisted Tailscale address
    }
  }
  const allowTailscale = raw.allowTailscale === true && Boolean(tailscaleAddress);

  let publicAddress: string | undefined;
  if (typeof raw.publicAddress === 'string' && raw.publicAddress.trim()) {
    try {
      const norm = normalizeMeshAddressInput(raw.publicAddress, defaultPort);
      if (isSafePublicProbeTarget(norm.host)) publicAddress = raw.publicAddress.trim();
    } catch {
      // Drop invalid persisted Public address
    }
  }
  const allowPublic = raw.allowPublic === true && Boolean(publicAddress);

  return {
    allowLan: !allowLan && !allowTailscale && !allowPublic ? true : allowLan,
    ...(lanAddress ? { lanAddress } : {}),
    allowTailscale,
    ...(tailscaleAddress ? { tailscaleAddress } : {}),
    allowPublic,
    ...(publicAddress ? { publicAddress } : {}),
  };
}

function extractHostHeaderHostname(hostHeader: string | undefined | null): string | null {
  if (!hostHeader || typeof hostHeader !== 'string') return null;
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const parsed = new URL(`https://${trimmed}`);
    return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '') || null;
  } catch {
    return null;
  }
}

function extractConfiguredHost(raw: string | undefined, defaultPort: number): string | null {
  if (!raw?.trim()) return null;
  try {
    return normalizeMeshAddressInput(raw, defaultPort).host;
  } catch {
    return null;
  }
}

/**
 * Evaluates whether an inbound HTTP or WebSocket connection is permitted under
 * this device's `MeshConnectionAddressConfig`.
 *
 * Enforces BOTH:
 * 1. Remote TCP socket IP classification (loopback / LAN / Tailscale / Public).
 * 2. HTTP `Host` header scope check (prevents accidental exposure through a
 *    local reverse proxy when Public or Tailscale is disabled).
 */
export function isInboundConnectionAllowed(input: {
  remoteAddress?: string | null;
  requestHost?: string | null;
  config?: MeshConnectionAddressConfig | null;
  defaultPort?: number;
}): { allowed: boolean; scope: MeshInboundAddressScope; reason?: string } {
  const defaultPort = input.defaultPort ?? 8787;
  const cfg = normalizePersistedConnectionAddressConfig(input.config, defaultPort);
  const tailscaleEnabled = cfg.allowTailscale && Boolean(cfg.tailscaleAddress);
  const publicEnabled = cfg.allowPublic && Boolean(cfg.publicAddress);

  const scope = classifyRemoteIpScope(input.remoteAddress);

  // 1. Check remote socket IP scope first.
  if (scope === 'unknown') {
    return { allowed: false, scope, reason: 'Unrecognized remote IP address' };
  }
  if (scope === 'tailscale' && !tailscaleEnabled) {
    return {
      allowed: false,
      scope,
      reason: 'Tailscale inbound connections are disabled; configure a Tailscale address on this device to allow them',
    };
  }
  if (scope === 'public' && !publicEnabled) {
    return {
      allowed: false,
      scope,
      reason: 'Public inbound connections are disabled; configure a public domain or IP on this device to allow them',
    };
  }
  if (scope === 'lan' && !cfg.allowLan) {
    // Allow a LAN reverse proxy / NAT hairpin ONLY if the request explicitly targets an enabled Public or Tailscale host.
    const reqHost = extractHostHeaderHostname(input.requestHost);
    const configuredPublicHost = publicEnabled ? extractConfiguredHost(cfg.publicAddress, defaultPort) : null;
    const configuredTsHost = tailscaleEnabled ? extractConfiguredHost(cfg.tailscaleAddress, defaultPort) : null;
    const matchesAllowedExternalHost =
      Boolean(reqHost) && (reqHost === configuredPublicHost || reqHost === configuredTsHost);
    if (!matchesAllowedExternalHost) {
      return {
        allowed: false,
        scope,
        reason: 'LAN inbound connections are disabled on this device',
      };
    }
  }

  // 2. Check HTTP Host header to block accidental reverse-proxy exposure for disabled scopes.
  const reqHost = extractHostHeaderHostname(input.requestHost);
  if (reqHost) {
    const hostIpScope = net.isIP(reqHost) !== 0 ? classifyRemoteIpScope(reqHost) : null;
    if (hostIpScope === 'tailscale' && !tailscaleEnabled) {
      return {
        allowed: false,
        scope: 'tailscale',
        reason: 'Tailscale Host access is disabled on this device',
      };
    }
    if (hostIpScope === 'public' && !publicEnabled) {
      return {
        allowed: false,
        scope: 'public',
        reason: 'Public Host access is disabled on this device',
      };
    }
    if (hostIpScope === 'lan' && !cfg.allowLan) {
      return {
        allowed: false,
        scope: 'lan',
        reason: 'LAN Host access is disabled on this device',
      };
    }
    if (!hostIpScope) {
      const isLocalHostName =
        reqHost === 'localhost' ||
        reqHost.endsWith('.localhost') ||
        isValidLocalLanHostname(reqHost);
      if (!isLocalHostName) {
        const configuredTsHost = tailscaleEnabled ? extractConfiguredHost(cfg.tailscaleAddress, defaultPort) : null;
        const configuredPublicHost = publicEnabled ? extractConfiguredHost(cfg.publicAddress, defaultPort) : null;
        if (reqHost.endsWith('.ts.net')) {
          if (!tailscaleEnabled) {
            return {
              allowed: false,
              scope: 'tailscale',
              reason: 'Tailscale MagicDNS access is disabled on this device',
            };
          }
        } else if (reqHost !== configuredTsHost && reqHost !== configuredPublicHost) {
          if (!publicEnabled) {
            return {
              allowed: false,
              scope: 'public',
              reason: 'Public domain access is disabled on this device',
            };
          }
        }
      }
    }
  }

  return { allowed: true, scope };
}

/**
 * Resolves the concrete advertised endpoints, discovery candidates, TLS leaf
 * certificate SANs, and mDNS host for this device from its `MeshConnectionAddressConfig`.
 */
export function resolveMeshConnectionPlan(input: {
  config?: Partial<MeshConnectionAddressConfig> | null;
  listenPort: number;
  listenHost?: string;
  discoveredLanIpv4s: readonly string[];
}): ResolvedMeshConnectionPlan {
  const port = input.listenPort;
  const config = normalizePersistedConnectionAddressConfig(input.config, port);
  const listenHost = input.listenHost ?? '0.0.0.0';
  const tailscaleEnabled = config.allowTailscale && Boolean(config.tailscaleAddress);
  const publicEnabled = config.allowPublic && Boolean(config.publicAddress);

  const endpoints: ResolvedMeshConnectionEndpoint[] = [];
  const seenOrigin = new Set<string>();
  const sanIps = new Set<string>(['127.0.0.1']);
  const sanDns = new Set<string>(['localhost']);

  const pushEndpoint = (ep: ResolvedMeshConnectionEndpoint) => {
    if (seenOrigin.has(ep.origin)) return;
    seenOrigin.add(ep.origin);
    endpoints.push(ep);
    if (net.isIP(ep.host) !== 0) {
      sanIps.add(ep.host);
    } else {
      sanDns.add(ep.host);
    }
  };

  const isLoopbackBind = listenHost === '127.0.0.1' || listenHost === '::1';

  // 1. LAN endpoints (default enabled)
  if (config.allowLan) {
    if (config.lanAddress) {
      const norm = normalizeMeshAddressInput(config.lanAddress, port);
      pushEndpoint({
        kind: 'lan',
        origin: norm.origin,
        host: norm.host,
        port: norm.port,
        source: 'manual',
      });
    } else if (isLoopbackBind) {
      pushEndpoint({
        kind: 'lan',
        origin: `https://127.0.0.1:${port}`,
        host: '127.0.0.1',
        port,
        source: 'auto',
      });
    } else {
      for (const ip of input.discoveredLanIpv4s) {
        if (!isLanIpHost(ip)) continue;
        const formatted = ip.includes(':') && !ip.startsWith('[') ? `[${ip}]` : ip;
        pushEndpoint({
          kind: 'lan',
          origin: port === 443 ? `https://${formatted}` : `https://${formatted}:${port}`,
          host: ip,
          port,
          source: 'auto',
        });
      }
    }
    if (!isLoopbackBind) {
      for (const ip of input.discoveredLanIpv4s) {
        if (isLanIpHost(ip)) sanIps.add(ip);
      }
    }
  }

  // 2. Tailscale endpoint (ONLY when explicitly enabled + configured)
  if (tailscaleEnabled && config.tailscaleAddress) {
    const norm = normalizeMeshAddressInput(config.tailscaleAddress, port);
    pushEndpoint({
      kind: 'tailscale',
      origin: norm.origin,
      host: norm.host,
      port: norm.port,
      source: 'manual',
    });
  }

  // 3. Public endpoint (ONLY when explicitly enabled + configured)
  if (publicEnabled && config.publicAddress) {
    const norm = normalizeMeshAddressInput(config.publicAddress, port);
    pushEndpoint({
      kind: 'public',
      origin: norm.origin,
      host: norm.host,
      port: norm.port,
      source: 'manual',
    });
  }

  // Fallback to loopback if no LAN NICs were found while only LAN is enabled
  if (endpoints.length === 0) {
    pushEndpoint({
      kind: 'lan',
      origin: `https://127.0.0.1:${port}`,
      host: '127.0.0.1',
      port,
      source: 'auto',
    });
  }

  let mdnsHost = '127.0.0.1';
  if (!isLoopbackBind && config.allowLan) {
    const manualLanIp =
      config.lanAddress && net.isIP(normalizeMeshAddressInput(config.lanAddress, port).host) === 4
        ? normalizeMeshAddressInput(config.lanAddress, port).host
        : undefined;
    mdnsHost = manualLanIp ?? input.discoveredLanIpv4s[0] ?? '127.0.0.1';
  }

  return {
    config,
    endpoints,
    origins: endpoints.map((e) => e.origin),
    candidates: endpoints.map((e) => ({ kind: e.kind, origin: e.origin })),
    sanIps: Array.from(sanIps),
    sanDns: Array.from(sanDns),
    mdnsHost,
    allowedInboundScopes: {
      lan: config.allowLan,
      tailscale: tailscaleEnabled,
      public: publicEnabled,
    },
  };
}

/**
 * Passively inspects local network interfaces (zero subprocesses) to find
 * RFC1918 LAN IPv4 addresses and optional Tailscale CGNAT (`100.64.0.0/10`)
 * IPv4 addresses for UI suggestions. Never auto-enables Tailscale.
 */
export function detectLocalInterfaceHints(): {
  lanIpv4s: string[];
  tailscaleIpv4s: string[];
} {
  const lanSet = new Set<string>();
  const tsSet = new Set<string>();
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal) continue;
      if (entry.family !== 'IPv4' && (entry.family as unknown) !== 4) continue;
      const ip = entry.address.trim();
      const scope = classifyRemoteIpScope(ip);
      if (scope === 'lan') lanSet.add(ip);
      else if (scope === 'tailscale') tsSet.add(ip);
    }
  }
  return {
    lanIpv4s: Array.from(lanSet),
    tailscaleIpv4s: Array.from(tsSet),
  };
}
