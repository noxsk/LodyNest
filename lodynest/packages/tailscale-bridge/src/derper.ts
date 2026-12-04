import type { ManagedProcessSpec } from '../../server/src/runtimes.ts';

export interface SelfHostedDerpOptions {
  /** Path to `derper` binary (default: `derper` on PATH). */
  binaryPath?: string;
  /** Public IPv4 (or IPv6) of the VPS running `derper`. */
  publicIp: string;
  /** Optional hostname (for self-signed/manual cert mode, can be IP or arbitrary label like `derp.lodynest.local`). */
  hostname?: string;
  /** HTTPS listen port for DERP (default: `3443` to avoid colliding with LodyNest gateway `8443`). */
  derpPort?: number;
  /** UDP STUN port for NAT traversal (default: `3478`). */
  stunPort?: number;
  /** Directory containing `manual` certs (`<hostname>.crt` & `<hostname>.key`). */
  certDir: string;
  /** Tailscale ACL Region ID (private custom regions MUST be >= 900; default: `901`). */
  regionId?: number;
  /** Short region code shown in `tailscale netcheck` (default: `lodynest`). */
  regionCode?: string;
  /** Human-readable region name. */
  regionName?: string;
  /**
   * Security invariant: `--verify-clients` MUST remain true so only nodes authenticated
   * to the same Tailscale tailnet (via local `tailscaled`) can relay traffic through this VPS.
   */
  verifyClients?: true;
}

/**
 * Generates a `ManagedProcessSpec` for running a private Tailscale `derper` relay
 * alongside `lodynest server`. Always passes `--verify-clients` to prevent open-relay abuse.
 */
export function buildDerperProcessSpec(options: SelfHostedDerpOptions): ManagedProcessSpec {
  const derpPort = options.derpPort ?? 3443;
  const stunPort = options.stunPort ?? 3478;
  const hostname = options.hostname ?? options.publicIp;

  return {
    name: 'tailscale-derper',
    command: options.binaryPath ?? 'derper',
    args: [
      `--hostname=${hostname}`,
      `--a=:${derpPort}`,
      '--http-port=-1',
      `--stun-port=${stunPort}`,
      '--certmode=manual',
      `--certdir=${options.certDir}`,
      '--verify-clients',
    ],
    autoRestart: true,
    maxRestarts: 10,
  };
}

/**
 * Generates the exact Tailscale ACL `derpMap` JSON snippet to paste into
 * Tailscale Admin Console -> Access Controls (or Headscale `derp.yaml`).
 * Supports bare public IP (`InsecureForTests: true` is NOT needed if using IPv4 + CertName
 * or self-signed cert pinned via `CertName` sha256 in modern Tailscale).
 */
export function generateTailscaleDerpMapSnippet(options: {
  publicIp: string;
  hostname?: string;
  derpPort?: number;
  stunPort?: number;
  regionId?: number;
  regionCode?: string;
  regionName?: string;
  leafCertSha256Hex?: string;
}): Record<string, unknown> {
  const regionId = options.regionId ?? 901;
  const derpPort = options.derpPort ?? 3443;
  const stunPort = options.stunPort ?? 3478;
  const isBareIp = /^[0-9.]+$/.test(options.publicIp) || options.publicIp.includes(':');
  const node: Record<string, unknown> = {
    Name: `${regionId}a`,
    RegionID: regionId,
    HostName: options.hostname ?? options.publicIp,
    IPv4: /^[0-9.]+$/.test(options.publicIp) ? options.publicIp : undefined,
    DERPPort: derpPort,
    STUNPort: stunPort,
  };
  if (isBareIp && options.leafCertSha256Hex) {
    node.CertName = `sha256-raw:${options.leafCertSha256Hex.toLowerCase()}`;
  }

  return {
    derpMap: {
      OmitDefaultRegions: false,
      Regions: {
        [String(regionId)]: {
          RegionID: regionId,
          RegionCode: options.regionCode ?? 'lodynest',
          RegionName: options.regionName ?? 'LodyNest Self-Hosted Hub',
          Nodes: [node],
        },
      },
    },
  };
}
