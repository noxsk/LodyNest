import { execFileSync } from 'node:child_process';

export interface TailscaleProbeResult {
  available: boolean;
  running: boolean;
  ipv4?: string;
  magicDnsName?: string;
  tailnetName?: string;
}

/**
 * Best-effort probe of local `tailscaled` status. Never throws when Tailscale is
 * not installed or not logged in.
 */
export function probeLocalTailscale(timeoutMs = 2_000): TailscaleProbeResult {
  try {
    const raw = execFileSync('tailscale', ['status', '--json'], {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed = JSON.parse(raw) as {
      BackendState?: string;
      Self?: { TailscaleIPs?: string[]; DNSName?: string };
      CurrentTailnet?: { Name?: string };
    };
    const running = parsed.BackendState === 'Running';
    const ipv4 = parsed.Self?.TailscaleIPs?.find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
    const dnsRaw = parsed.Self?.DNSName?.replace(/\.$/, '').trim();
    const magicDnsName = dnsRaw && dnsRaw.length > 0 ? dnsRaw : undefined;
    const tailnetName = parsed.CurrentTailnet?.Name?.trim() || undefined;
    return {
      available: true,
      running,
      ...(ipv4 ? { ipv4 } : {}),
      ...(magicDnsName ? { magicDnsName } : {}),
      ...(tailnetName ? { tailnetName } : {}),
    };
  } catch {
    return { available: false, running: false };
  }
}
