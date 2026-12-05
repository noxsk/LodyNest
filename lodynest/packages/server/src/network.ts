import os from 'node:os';
import { encodeBootstrapUri, type CaFingerprint } from '../../pki/src/index.ts';
import { probeLocalTailscale, type TailscaleProbeResult } from './tailscale.ts';

export type ServerEndpointKind = 'public' | 'tailscale' | 'lan' | 'local';

export interface DiscoveredServerEndpoint {
  kind: ServerEndpointKind;
  label: string;
  host: string;
  origin: string;
  bootstrapUri?: string;
}

export interface NetworkDiscoveryResult {
  lanIpv4s: string[];
  allIpv4s: string[];
  tailscale: TailscaleProbeResult;
  primaryHost: string;
  sanIps: string[];
  sanDns: string[];
  trustedOrigins: string[];
  endpoints: DiscoveredServerEndpoint[];
}

const VIRTUAL_IFACE_PATTERN =
  /^(lo|utun|tun|tap|tailscale|docker|br-|veth|virbr|vmnet|vboxnet|awdl|llw|anpi|bridge|gif|stf|wg)/i;
const PREFERRED_LAN_IFACE_PATTERN = /^(en0|en1|eth0|eth1|wlan0|wlp|enp|wi-?fi|ethernet)/i;

function isIpv4(address: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(address);
}

function isLinkLocalIpv4(ip: string): boolean {
  return ip.startsWith('169.254.');
}

function isTailscaleCgnatIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127;
}

function isFakeIpProxyTunIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
}

function isPrivateLanIpv4(ip: string): boolean {
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31;
}

export function formatHttpsOrigin(host: string, port: number): string {
  const cleanHost = host.trim();
  const formattedHost =
    cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost;
  return port === 443 ? `https://${formattedHost}` : `https://${formattedHost}:${port}`;
}

export function isBareIpHost(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '');
  return isIpv4(clean) || clean.includes(':');
}

/**
 * Discovers all locally reachable LAN IPv4 addresses, Tailscale IP/MagicDNS,
 * TLS SANs, Better Auth trustedOrigins, and user-facing endpoints so ANY machine
 * (VPS, Mac mini, laptop, Windows/Linux desktop) can become a LodyNest Server
 * with zero mandatory manual IP configuration.
 */
export function discoverLocalNetworkEndpoints(options?: {
  port?: number;
  publicIp?: string;
  domain?: string;
  tailscaleIp?: string;
  detectTailscale?: boolean;
  tailscaleProbeOverride?: TailscaleProbeResult;
  caFingerprint?: CaFingerprint;
  serverName?: string;
}): NetworkDiscoveryResult {
  const port = options?.port ?? 8443;
  const ts: TailscaleProbeResult =
    options?.tailscaleProbeOverride ??
    (options?.detectTailscale !== false
      ? probeLocalTailscale()
      : { available: false, running: false });

  const tailscaleIpv4 = options?.tailscaleIp?.trim() || (ts.running ? ts.ipv4 : undefined);
  const tailscaleMagicDns = ts.running ? ts.magicDnsName : undefined;

  const scoredLan: Array<{ ip: string; score: number }> = [];
  const allIpv4Set = new Set<string>(['127.0.0.1']);

  const ifaces = os.networkInterfaces();
  for (const [ifaceName, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal) continue;
      if (entry.family !== 'IPv4' && (entry.family as unknown) !== 4) continue;
      const ip = entry.address.trim();
      if (!isIpv4(ip) || isLinkLocalIpv4(ip)) continue;
      allIpv4Set.add(ip);

      if (ip === tailscaleIpv4 || isTailscaleCgnatIpv4(ip) || isFakeIpProxyTunIpv4(ip)) continue;

      let score = 10;
      if (PREFERRED_LAN_IFACE_PATTERN.test(ifaceName)) score += 50;
      if (isPrivateLanIpv4(ip)) score += 20;
      if (VIRTUAL_IFACE_PATTERN.test(ifaceName)) score -= 40;
      scoredLan.push({ ip, score });
    }
  }

  scoredLan.sort((a, b) => b.score - a.score || a.ip.localeCompare(b.ip));
  const lanIpv4s: string[] = [];
  const seenLan = new Set<string>();
  for (const item of scoredLan) {
    if (!seenLan.has(item.ip)) {
      seenLan.add(item.ip);
      lanIpv4s.push(item.ip);
    }
  }

  const explicitDomain = options?.domain?.trim().toLowerCase() || undefined;
  const explicitPublicIp = options?.publicIp?.trim() || undefined;

  const primaryHost =
    explicitDomain ||
    explicitPublicIp ||
    lanIpv4s[0] ||
    tailscaleIpv4 ||
    '127.0.0.1';

  const sanIps = new Set<string>(allIpv4Set);
  if (explicitPublicIp && isBareIpHost(explicitPublicIp)) {
    sanIps.add(explicitPublicIp.replace(/^\[|\]$/g, ''));
  }
  if (tailscaleIpv4) {
    sanIps.add(tailscaleIpv4);
  }

  const sanDns = new Set<string>(['localhost']);
  if (explicitDomain) sanDns.add(explicitDomain);
  if (explicitPublicIp && !isBareIpHost(explicitPublicIp)) {
    sanDns.add(explicitPublicIp.toLowerCase());
  }
  if (tailscaleMagicDns) sanDns.add(tailscaleMagicDns.toLowerCase());

  const trustedOriginSet = new Set<string>([
    formatHttpsOrigin('127.0.0.1', port),
    formatHttpsOrigin('localhost', port),
  ]);
  for (const ip of sanIps) {
    trustedOriginSet.add(formatHttpsOrigin(ip, port));
  }
  for (const dns of sanDns) {
    trustedOriginSet.add(formatHttpsOrigin(dns, port));
  }

  const endpoints: DiscoveredServerEndpoint[] = [];
  const seenOrigin = new Set<string>();
  const tailscaleOrigin = tailscaleIpv4 ? formatHttpsOrigin(tailscaleIpv4, port) : undefined;

  const pushEndpoint = (kind: ServerEndpointKind, label: string, host: string) => {
    const origin = formatHttpsOrigin(host, port);
    if (seenOrigin.has(origin)) return;
    seenOrigin.add(origin);
    const bootstrapUri = options?.caFingerprint
      ? encodeBootstrapUri({
          url: origin,
          caFingerprint: options.caFingerprint,
          ...(tailscaleOrigin && origin !== tailscaleOrigin ? { tailscaleUrl: tailscaleOrigin } : {}),
          ...(options.serverName ? { name: options.serverName } : {}),
        })
      : undefined;
    endpoints.push({
      kind,
      label,
      host,
      origin,
      ...(bootstrapUri ? { bootstrapUri } : {}),
    });
  };

  if (explicitDomain) {
    pushEndpoint('public', 'Domain', explicitDomain);
  }
  if (explicitPublicIp && explicitPublicIp !== '127.0.0.1' && explicitPublicIp !== 'localhost') {
    const isLan = seenLan.has(explicitPublicIp);
    const isTs = explicitPublicIp === tailscaleIpv4;
    if (!isLan && !isTs) {
      pushEndpoint('public', 'Public', explicitPublicIp);
    }
  }
  for (let i = 0; i < lanIpv4s.length; i += 1) {
    pushEndpoint('lan', i === 0 ? 'LAN' : `LAN (${i + 1})`, lanIpv4s[i]!);
  }
  if (tailscaleIpv4) {
    pushEndpoint('tailscale', 'Tailscale', tailscaleIpv4);
  }
  if (tailscaleMagicDns) {
    pushEndpoint('tailscale', 'Tailscale MagicDNS', tailscaleMagicDns);
  }
  pushEndpoint('local', 'This device (loopback)', '127.0.0.1');

  return {
    lanIpv4s,
    allIpv4s: Array.from(allIpv4Set),
    tailscale: ts,
    primaryHost,
    sanIps: Array.from(sanIps),
    sanDns: Array.from(sanDns),
    trustedOrigins: Array.from(trustedOriginSet),
    endpoints,
  };
}
