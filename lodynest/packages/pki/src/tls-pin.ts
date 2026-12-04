import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { derToPem } from './asn1.ts';
import {
  computeCertSpkiFingerprint,
  fingerprintsEqual,
  parseSpkiFingerprint,
  type CaFingerprint,
} from './fingerprint.ts';
import { normalizeHttpsOriginStrict } from './bootstrap.ts';

export class TlsPinVerificationError extends Error {
  readonly code:
    | 'tls_connect_failed'
    | 'missing_peer_certificate'
    | 'ca_fingerprint_mismatch'
    | 'chain_verification_failed'
    | 'host_san_mismatch'
    | 'certificate_expired';

  constructor(code: TlsPinVerificationError['code'], message: string) {
    super(message);
    this.name = 'TlsPinVerificationError';
    this.code = code;
  }
}

export interface VerifyTlsPinResult {
  origin: string;
  caCertPem: string;
  leafCertPem: string;
  caFingerprint: CaFingerprint;
}

function collectPeerChain(peer: tls.DetailedPeerCertificate): crypto.X509Certificate[] {
  const chain: crypto.X509Certificate[] = [];
  const seen = new Set<string>();
  let current: tls.DetailedPeerCertificate | undefined = peer;
  while (current && current.raw && current.raw.length > 0) {
    const key = current.fingerprint256 || current.raw.toString('hex');
    if (seen.has(key)) break;
    seen.add(key);
    chain.push(new crypto.X509Certificate(current.raw));
    if (!current.issuerCertificate || current.issuerCertificate === current) {
      break;
    }
    current = current.issuerCertificate;
  }
  return chain;
}

/**
 * Connects to a LodyNest HTTPS server, extracts its presented certificate chain,
 * and strictly verifies:
 *   1. The Root CA in the chain matches the out-of-band SPKI SHA-256 fingerprint (constant-time).
 *   2. The Server Leaf cert is cryptographically signed by that Root CA and within validity window.
 *   3. The Server Leaf cert's SAN matches the requested IP or DNS hostname.
 *
 * Returns the verified Root CA PEM suitable for pinning via `NODE_EXTRA_CA_CERTS`
 * or Electron `session.setCertificateVerifyProc`.
 */
export async function verifyAndExtractPinnedCa(options: {
  url: string;
  expectedCaFingerprint: CaFingerprint | string;
  timeoutMs?: number;
  now?: Date;
}): Promise<VerifyTlsPinResult> {
  const origin = normalizeHttpsOriginStrict(options.url);
  const parsedUrl = new URL(origin);
  const host = parsedUrl.hostname.replace(/^\[|\]$/g, '');
  const port = parsedUrl.port ? Number(parsedUrl.port) : 443;
  const expected =
    typeof options.expectedCaFingerprint === 'string'
      ? parseSpkiFingerprint(options.expectedCaFingerprint)
      : options.expectedCaFingerprint;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const now = options.now ?? new Date();

  const chain = await new Promise<crypto.X509Certificate[]>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn();
    };

    const socket = tls.connect({
      host,
      port,
      // Only place in LodyNest where CA verification is deferred to our explicit
      // SPKI fingerprint + chain + SAN verifier below.
      rejectUnauthorized: false,
      servername: net.isIP(host) ? undefined : host,
    });

    socket.setTimeout(timeoutMs, () => {
      finish(() =>
        reject(
          new TlsPinVerificationError(
            'tls_connect_failed',
            `TLS handshake timed out after ${timeoutMs}ms`
          )
        )
      );
    });

    socket.once('error', (err) => {
      finish(() =>
        reject(
          new TlsPinVerificationError('tls_connect_failed', `TLS handshake failed: ${err.message}`)
        )
      );
    });

    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate(true);
      if (!peer || !peer.raw || peer.raw.length === 0) {
        finish(() =>
          reject(
            new TlsPinVerificationError(
              'missing_peer_certificate',
              'Server did not present a TLS certificate'
            )
          )
        );
        return;
      }
      const certs = collectPeerChain(peer);
      finish(() => resolve(certs));
    });
  });

  if (chain.length === 0) {
    throw new TlsPinVerificationError('missing_peer_certificate', 'Empty peer certificate chain');
  }

  const leaf = chain[0]!;
  // Find the certificate in the presented chain whose SPKI matches the out-of-band fingerprint.
  let matchedCa: crypto.X509Certificate | undefined;
  let matchedFp: CaFingerprint | undefined;
  for (const cert of chain) {
    const fp = computeCertSpkiFingerprint(cert.raw);
    if (fingerprintsEqual(fp.bytes, expected.bytes)) {
      matchedCa = cert;
      matchedFp = fp;
      break;
    }
  }

  if (!matchedCa || !matchedFp) {
    const observed = chain.map((c) => computeCertSpkiFingerprint(c.raw).humanCode).join(', ');
    throw new TlsPinVerificationError(
      'ca_fingerprint_mismatch',
      `Server Root CA SPKI fingerprint mismatch (possible MITM). Expected ${expected.humanCode}, observed [${observed}]`
    );
  }

  if (!matchedCa.ca) {
    throw new TlsPinVerificationError(
      'chain_verification_failed',
      'Matched certificate is not a valid Root CA (BasicConstraints CA=TRUE missing)'
    );
  }

  // Verify leaf -> CA signature & issuer binding (or single-cert chain if self-signed CA).
  if (leaf !== matchedCa) {
    if (!leaf.verify(matchedCa.publicKey) || !leaf.checkIssued(matchedCa)) {
      throw new TlsPinVerificationError(
        'chain_verification_failed',
        'Server leaf certificate is not validly signed by the pinned Root CA'
      );
    }
  }

  // Verify temporal validity for both leaf and CA.
  for (const [label, cert] of [
    ['Leaf certificate', leaf],
    ['Root CA', matchedCa],
  ] as const) {
    const validFrom = Date.parse(cert.validFrom);
    const validTo = Date.parse(cert.validTo);
    if (!Number.isFinite(validFrom) || !Number.isFinite(validTo)) {
      throw new TlsPinVerificationError(
        'certificate_expired',
        `${label} has unparseable validity dates`
      );
    }
    const nowMs = now.getTime();
    if (nowMs < validFrom || nowMs > validTo) {
      throw new TlsPinVerificationError(
        'certificate_expired',
        `${label} is not valid at ${now.toISOString()} (valid ${cert.validFrom} .. ${cert.validTo})`
      );
    }
  }

  // Verify SAN matches the target IP or DNS hostname.
  const hostValid = net.isIP(host) ? Boolean(leaf.checkIP(host)) : Boolean(leaf.checkHost(host));
  if (!hostValid) {
    throw new TlsPinVerificationError(
      'host_san_mismatch',
      `Server leaf certificate SAN does not match target host "${host}"`
    );
  }

  return {
    origin,
    caCertPem: derToPem(matchedCa.raw, 'CERTIFICATE'),
    leafCertPem: derToPem(leaf.raw, 'CERTIFICATE'),
    caFingerprint: matchedFp,
  };
}
