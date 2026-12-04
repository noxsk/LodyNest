import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import test from 'node:test';
import {
  computeCertSpkiFingerprint,
  decodeBootstrapUri,
  encodeBootstrapUri,
  fingerprintsEqual,
  generateAppleMobileConfig,
  generatePrivateRootCa,
  generateServerLeafCert,
  parseSpkiFingerprint,
  TlsPinVerificationError,
  verifyAndExtractPinnedCa,
} from '../src/index.ts';

test('generates valid ECDSA P-256 Root CA and multi-SAN Leaf verified by Node X509Certificate', () => {
  const ca = generatePrivateRootCa();
  const leaf = generateServerLeafCert({
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    commonName: '127.0.0.1',
    ips: ['127.0.0.1', '100.64.0.10', '::1'],
    dnsNames: ['lodynest.local'],
  });

  const parsedCa = new crypto.X509Certificate(ca.certPem);
  const parsedLeaf = new crypto.X509Certificate(leaf.certPem);

  assert.equal(parsedCa.ca, true);
  assert.equal(parsedLeaf.ca, false);
  assert.equal(parsedLeaf.verify(parsedCa.publicKey), true);
  assert.equal(parsedLeaf.checkIssued(parsedCa), true);
  assert.equal(parsedLeaf.checkIP('127.0.0.1'), '127.0.0.1');
  assert.equal(parsedLeaf.checkIP('100.64.0.10'), '100.64.0.10');
  assert.equal(parsedLeaf.checkIP('::1'), '::1');
  assert.equal(parsedLeaf.checkHost('lodynest.local'), 'lodynest.local');
  assert.equal(parsedLeaf.checkIP('8.8.8.8'), undefined);
});

test('SPKI fingerprint formats and Bootstrap URI round-trip strictly', () => {
  const ca = generatePrivateRootCa();
  const fp = computeCertSpkiFingerprint(ca.certPem);

  assert.equal(fp.bytes.length, 32);
  assert.equal(fp.hex.length, 64);
  assert.equal(fp.base32.length, 52);
  assert.match(fp.humanCode, /^[0-9A-F]{4}(?:-[0-9A-F]{4}){7}$/);

  const reparsedFromBase32 = parseSpkiFingerprint(fp.base32);
  const reparsedFromHex = parseSpkiFingerprint(`sha256:${fp.hex}`);
  assert.equal(fingerprintsEqual(fp.bytes, reparsedFromBase32.bytes), true);
  assert.equal(fingerprintsEqual(fp.bytes, reparsedFromHex.bytes), true);

  const uri = encodeBootstrapUri({
    url: 'https://203.0.113.10:8443',
    caFingerprint: fp,
    tailscaleUrl: 'https://100.64.0.5:8443',
    name: 'home-vps',
  });
  assert.ok(uri.startsWith('lodynest://v1?'));

  const decoded = decodeBootstrapUri(uri);
  assert.equal(decoded.url, 'https://203.0.113.10:8443');
  assert.equal(decoded.tailscaleUrl, 'https://100.64.0.5:8443');
  assert.equal(decoded.name, 'home-vps');
  assert.equal(fingerprintsEqual(decoded.caFingerprint.bytes, fp.bytes), true);

  // Reject http:// and credentials in URI
  assert.throws(() => encodeBootstrapUri({ url: 'http://127.0.0.1:8443', caFingerprint: fp }));
  assert.throws(() =>
    encodeBootstrapUri({ url: 'https://user:pass@127.0.0.1:8443', caFingerprint: fp })
  );
});

test('generates valid Apple .mobileconfig containing Root CA payload and SPKI code', () => {
  const ca = generatePrivateRootCa();
  const fp = computeCertSpkiFingerprint(ca.certPem);
  const xml = generateAppleMobileConfig({
    caCertPem: ca.certPem,
    serverLabel: '203.0.113.10:8443',
  });

  assert.ok(xml.includes('com.apple.security.root'));
  assert.ok(xml.includes(fp.humanCode));
  assert.ok(xml.includes(new crypto.X509Certificate(ca.certPem).raw.toString('base64')));
});

test('real loopback TLS SPKI pinning succeeds for valid CA, rejects MITM, and validates Node HTTPS trust', async () => {
  const realCa = generatePrivateRootCa();
  const realLeaf = generateServerLeafCert({
    caCertPem: realCa.certPem,
    caKeyPem: realCa.keyPem,
    commonName: '127.0.0.1',
    ips: ['127.0.0.1'],
  });
  const realFp = computeCertSpkiFingerprint(realCa.certPem);

  // Start real HTTPS server presenting fullchain (leaf + private root CA)
  const server = https.createServer(
    {
      key: realLeaf.keyPem,
      cert: realLeaf.fullchainPem,
    },
    (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    }
  );

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const origin = `https://127.0.0.1:${addr.port}`;

  try {
    // 1. Valid SPKI fingerprint extracts verified CA PEM
    const verified = await verifyAndExtractPinnedCa({
      url: origin,
      expectedCaFingerprint: realFp,
    });
    assert.equal(verified.origin, origin);
    assert.equal(fingerprintsEqual(verified.caFingerprint.bytes, realFp.bytes), true);

    // 2. Subsequent strict Node HTTPS request trusting ONLY the extracted CA succeeds!
    const body = await new Promise<string>((resolve, reject) => {
      const req = https.get(
        origin,
        {
          ca: verified.caCertPem,
          rejectUnauthorized: true,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        }
      );
      req.on('error', reject);
    });
    assert.deepEqual(JSON.parse(body), { ok: true });

    // 3. MITM check: mismatched expected CA fingerprint MUST fail with ca_fingerprint_mismatch
    const attackerCa = generatePrivateRootCa();
    const attackerFp = computeCertSpkiFingerprint(attackerCa.certPem);
    await assert.rejects(
      () =>
        verifyAndExtractPinnedCa({
          url: origin,
          expectedCaFingerprint: attackerFp,
        }),
      (err: unknown) =>
        err instanceof TlsPinVerificationError && err.code === 'ca_fingerprint_mismatch'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('TLS pin verifier rejects Leaf certificate whose SAN does not match target IP', async () => {
  const ca = generatePrivateRootCa();
  const wrongIpLeaf = generateServerLeafCert({
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    commonName: '203.0.113.99',
    ips: ['203.0.113.99'],
  });
  const fp = computeCertSpkiFingerprint(ca.certPem);

  const server = https.createServer(
    { key: wrongIpLeaf.keyPem, cert: wrongIpLeaf.fullchainPem },
    (_req, res) => {
      res.end('ok');
    }
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  try {
    await assert.rejects(
      () =>
        verifyAndExtractPinnedCa({
          url: `https://127.0.0.1:${addr.port}`,
          expectedCaFingerprint: fp,
        }),
      (err: unknown) => err instanceof TlsPinVerificationError && err.code === 'host_san_mismatch'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
