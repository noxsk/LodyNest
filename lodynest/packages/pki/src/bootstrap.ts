import { parseSpkiFingerprint, type CaFingerprint } from './fingerprint.ts';

export const BOOTSTRAP_URI_PROTOCOL = 'lodynest:';
export const BOOTSTRAP_URI_VERSION = 'v1';

export interface BootstrapInfo {
  /** Canonical HTTPS origin of the public entrypoint (e.g. `https://1.2.3.4:8443`). */
  url: string;
  /** Root CA SPKI SHA-256 fingerprint for zero-MITM pinning. */
  caFingerprint: CaFingerprint;
  /** Optional Tailscale HTTPS origin (e.g. `https://100.64.0.1:8443`). */
  tailscaleUrl?: string;
  /** Optional human-friendly server profile label. */
  name?: string;
}

export function normalizeHttpsOriginStrict(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`LodyNest requires an https:// origin (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Bootstrap URL must not embed credentials');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new Error(`Bootstrap URL must be a bare origin without path (got ${parsed.pathname})`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Bootstrap URL must not include query string or hash');
  }
  return parsed.origin;
}

/**
 * Encodes an out-of-band connection string (`lodynest://v1?url=...&ca=...`).
 * Contains ONLY address + Root CA SPKI fingerprint — never login secrets.
 */
export function encodeBootstrapUri(input: {
  url: string;
  caFingerprint: CaFingerprint | string;
  tailscaleUrl?: string;
  name?: string;
}): string {
  const origin = normalizeHttpsOriginStrict(input.url);
  const fp =
    typeof input.caFingerprint === 'string'
      ? parseSpkiFingerprint(input.caFingerprint)
      : input.caFingerprint;

  const params = new URLSearchParams();
  params.set('url', origin);
  params.set('ca', fp.base32);
  if (input.tailscaleUrl?.trim()) {
    params.set('ts', normalizeHttpsOriginStrict(input.tailscaleUrl));
  }
  if (input.name?.trim()) {
    params.set('name', input.name.trim().slice(0, 64));
  }
  return `lodynest://${BOOTSTRAP_URI_VERSION}?${params.toString()}`;
}

export function decodeBootstrapUri(uri: string): BootstrapInfo {
  const trimmed = uri.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid LodyNest bootstrap URI');
  }
  if (parsed.protocol !== BOOTSTRAP_URI_PROTOCOL) {
    throw new Error(`Unsupported bootstrap URI scheme: ${parsed.protocol}`);
  }
  if (parsed.hostname !== BOOTSTRAP_URI_VERSION) {
    throw new Error(`Unsupported bootstrap URI version: ${parsed.hostname}`);
  }
  const rawUrl = parsed.searchParams.get('url');
  const rawCa = parsed.searchParams.get('ca');
  if (!rawUrl || !rawCa) {
    throw new Error('Bootstrap URI requires both "url" and "ca" query parameters');
  }
  const url = normalizeHttpsOriginStrict(rawUrl);
  const caFingerprint = parseSpkiFingerprint(rawCa);
  const rawTs = parsed.searchParams.get('ts');
  const tailscaleUrl = rawTs ? normalizeHttpsOriginStrict(rawTs) : undefined;
  const rawName = parsed.searchParams.get('name')?.trim();
  const name = rawName ? rawName.slice(0, 64) : undefined;

  return {
    url,
    caFingerprint,
    ...(tailscaleUrl ? { tailscaleUrl } : {}),
    ...(name ? { name } : {}),
  };
}
