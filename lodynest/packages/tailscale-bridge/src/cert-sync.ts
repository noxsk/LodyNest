import crypto from 'node:crypto';
import fs from 'node:fs';
import { generateServerLeafCert } from '../../pki/src/index.ts';
import {
  discoverLocalNetworkEndpoints,
  getServerPaths,
  loadServerState,
  probeLocalTailscale,
  resolveServerDataDir,
  type TailscaleProbeResult,
} from '../../server/src/index.ts';

export interface CertSanSyncResult {
  renewed: boolean;
  reason: string;
  tailscale: TailscaleProbeResult;
  sanIps: string[];
  sanDns: string[];
  irohRelayEligible: boolean;
}

/**
 * Determines whether upstream `iroh-relay` (Rust `packages/iroh-native`) can safely be enabled
 * without modifying any upstream Rust code.
 * Because `iroh-native` verifies TLS via OS/webpki public roots, it requires a public-trusted
 * domain or Tailscale MagicDNS (`*.ts.net` with `tailscale cert`) rather than a bare-IP private CA.
 */
export function isIrohRelayEligible(input: {
  publicHost: string;
  tailscaleMagicDns?: string;
  hasPublicTrustedCert?: boolean;
}): boolean {
  if (input.hasPublicTrustedCert) return true;
  if (input.tailscaleMagicDns && input.tailscaleMagicDns.endsWith('.ts.net')) return true;
  const isBareIp =
    /^\d{1,3}(\.\d{1,3}){3}$/.test(input.publicHost) || input.publicHost.includes(':');
  return !isBareIp && input.publicHost.includes('.');
}

function parseCertSans(pem: string): { ips: Set<string>; dns: Set<string> } {
  const x509 = new crypto.X509Certificate(pem);
  const ips = new Set<string>();
  const dns = new Set<string>();
  const raw = x509.subjectAltName ?? '';
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.startsWith('IP Address:')) {
      ips.add(trimmed.slice('IP Address:'.length).trim());
    } else if (trimmed.startsWith('DNS:')) {
      dns.add(trimmed.slice('DNS:'.length).trim().toLowerCase());
    }
  }
  return { ips, dns };
}

/**
 * Reconciles the server Leaf certificate's SAN list with live Tailscale status.
 * Re-signs ONLY the Leaf certificate under the existing Root CA so all pinned clients
 * (`caSpkiSha256`) continue trusting the server with ZERO re-pairing!
 */
export function syncTailscaleLeafCert(options?: {
  dataDir?: string;
  probeOverride?: TailscaleProbeResult;
  includeLanIps?: boolean;
}): CertSanSyncResult {
  const state = loadServerState(options?.dataDir);
  const paths = getServerPaths(resolveServerDataDir(options?.dataDir));
  const ts = options?.probeOverride ?? probeLocalTailscale();
  const existing = parseCertSans(state.fullchainPem);

  const desiredIps = new Set<string>(existing.ips);
  const desiredDns = new Set<string>(existing.dns);
  desiredIps.add('127.0.0.1');
  desiredDns.add('localhost');

  let needsRenewal = false;
  const changes: string[] = [];

  if (options?.includeLanIps !== false) {
    const net = discoverLocalNetworkEndpoints({
      port: state.config.ports.publicPort,
      domain: state.config.domain,
      detectTailscale: false,
      tailscaleProbeOverride: ts,
    });
    for (const lanIp of net.lanIpv4s) {
      if (!desiredIps.has(lanIp)) {
        desiredIps.add(lanIp);
        needsRenewal = true;
        changes.push(`added LAN IP ${lanIp}`);
      }
    }
  }

  const tsIp = ts.running
    ? (ts.ipv4 ?? (ts as { tailscaleIp?: string }).tailscaleIp)
    : undefined;
  if (tsIp && !desiredIps.has(tsIp)) {
    desiredIps.add(tsIp);
    needsRenewal = true;
    changes.push(`added Tailscale IP ${tsIp}`);
  }
  if (ts.running && ts.magicDnsName && !desiredDns.has(ts.magicDnsName.toLowerCase())) {
    desiredDns.add(ts.magicDnsName.toLowerCase());
    needsRenewal = true;
    changes.push(`added MagicDNS ${ts.magicDnsName}`);
  }

  const irohEligible = isIrohRelayEligible({
    publicHost: state.config.publicHost,
    tailscaleMagicDns: ts.magicDnsName,
  });

  if (!needsRenewal) {
    return {
      renewed: false,
      reason: 'Leaf certificate SANs already include current LAN & Tailscale endpoints.',
      tailscale: ts,
      sanIps: Array.from(desiredIps),
      sanDns: Array.from(desiredDns),
      irohRelayEligible: irohEligible,
    };
  }

  const caKeyPem = fs.readFileSync(paths.caKeyPath, 'utf8');
  const renewedLeaf = generateServerLeafCert({
    caCertPem: state.caCertPem,
    caKeyPem,
    commonName: state.config.publicHost,
    ips: Array.from(desiredIps),
    dnsNames: Array.from(desiredDns),
  });

  fs.writeFileSync(paths.leafKeyPath, renewedLeaf.keyPem, { mode: 0o600 });
  fs.writeFileSync(paths.leafCertPath, renewedLeaf.certPem, { mode: 0o644 });
  fs.writeFileSync(paths.fullchainPath, renewedLeaf.fullchainPem, { mode: 0o644 });

  // Persist updated tailscaleOrigin in config.json
  const port = state.config.ports.publicPort;
  const tsHost = tsIp ?? ts.magicDnsName;
  if (tsHost) {
    const nextConfig = {
      ...state.config,
      tailscaleOrigin: port === 443 ? `https://${tsHost}` : `https://${tsHost}:${port}`,
    };
    fs.writeFileSync(paths.configPath, JSON.stringify(nextConfig, null, 2) + '\n', { mode: 0o644 });
  }

  return {
    renewed: true,
    reason: `Renewed Leaf cert under existing Root CA (${changes.join(', ')}).`,
    tailscale: ts,
    sanIps: Array.from(desiredIps),
    sanDns: Array.from(desiredDns),
    irohRelayEligible: irohEligible,
  };
}
