import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initServerState, loadServerState } from '../../server/src/index.ts';
import { signEdDsaJwt } from '../../streams-gateway/src/index.ts';
import {
  buildDerperProcessSpec,
  generateTailscaleDerpMapSnippet,
  isAuthorizedTailscaleTargetHost,
  isIrohRelayEligible,
  syncTailscaleLeafCert,
  TailscalePreviewProxy,
} from '../src/index.ts';

test('SSRF guard restricts preview targets strictly to Tailscale CGNAT/ULA/MagicDNS', () => {
  assert.equal(isAuthorizedTailscaleTargetHost('100.64.0.1'), true);
  assert.equal(isAuthorizedTailscaleTargetHost('100.127.255.254'), true);
  assert.equal(isAuthorizedTailscaleTargetHost('fd7a:115c:a1e0::1'), true);
  assert.equal(isAuthorizedTailscaleTargetHost('macbook.tail1234.ts.net'), true);

  // Blocked SSRF targets
  assert.equal(isAuthorizedTailscaleTargetHost('169.254.169.254'), false);
  assert.equal(isAuthorizedTailscaleTargetHost('10.0.0.1'), false);
  assert.equal(isAuthorizedTailscaleTargetHost('192.168.1.10'), false);
  assert.equal(isAuthorizedTailscaleTargetHost('127.0.0.1'), false);
  assert.equal(isAuthorizedTailscaleTargetHost('100.63.255.255'), false);
  assert.equal(isAuthorizedTailscaleTargetHost('100.128.0.1'), false);
  assert.equal(isAuthorizedTailscaleTargetHost('evil.example.com'), false);
});

test('TailscalePreviewProxy registers via Ed25519 JWT, forwards HTTP preview, and revokes cleanly', async () => {
  const jwtKeys = crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  // Mock developer machine local dev server (e.g. Vite on localhost:5173)
  const devServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ previewPath: req.url, forwarded: req.headers['x-lodynest-preview-machine'] }));
  });
  await new Promise<void>((resolve) => devServer.listen(0, '127.0.0.1', resolve));
  const devAddr = devServer.address();
  assert(devAddr && typeof devAddr === 'object');

  const proxy = new TailscalePreviewProxy({
    jwtPublicKeyPem: jwtKeys.publicKey,
    allowLoopbackTargets: true,
  });
  const proxyServer = http.createServer((req, res) => void proxy.handleHttp(req, res));
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
  const proxyAddr = proxyServer.address();
  assert(proxyAddr && typeof proxyAddr === 'object');
  const proxyOrigin = `http://127.0.0.1:${proxyAddr.port}`;

  try {
    const token = signEdDsaJwt(
      { kind: 'streams', sub: 'dev_user', workspaceId: 'ws_1', scope: 'ordinary' },
      jwtKeys.privateKey,
      { expiresInSeconds: 120 }
    ).token;

    // 1. SSRF attempt to cloud metadata IP must fail with 403
    const ssrfRes = await fetch(`${proxyOrigin}/preview-proxy/_admin/register`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId: 'mach_01',
        targetHost: '169.254.169.254',
        targetPort: 80,
      }),
    });
    assert.equal(ssrfRes.status, 403);

    // 2. Valid registration succeeds
    const regRes = await fetch(`${proxyOrigin}/preview-proxy/_admin/register`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId: 'mach_01',
        targetHost: '127.0.0.1',
        targetPort: devAddr.port,
      }),
    });
    assert.equal(regRes.status, 200);
    const reg = (await regRes.json()) as { token: string; pathPrefix: string };

    // 3. Access preview path through proxy
    const previewRes = await fetch(`${proxyOrigin}${reg.pathPrefix}app/dashboard?tab=1`);
    assert.equal(previewRes.status, 200);
    const body = (await previewRes.json()) as { previewPath: string; forwarded: string };
    assert.equal(body.previewPath, '/app/dashboard?tab=1');
    assert.equal(body.forwarded, 'mach_01');

    // 4. Revoke tunnel -> subsequent access returns 404
    const delRes = await fetch(`${proxyOrigin}/preview-proxy/_admin/${reg.token}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(delRes.status, 200);

    const afterRevoke = await fetch(`${proxyOrigin}${reg.pathPrefix}app/dashboard`);
    assert.equal(afterRevoke.status, 404);
  } finally {
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    await new Promise<void>((resolve) => devServer.close(() => resolve()));
  }
});

test('syncTailscaleLeafCert adds Tailscale SANs while keeping Root CA SPKI fingerprint identical', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-ts-sync-'));
  try {
    const init = initServerState({
      dataDir: tmpDir,
      publicIp: '203.0.113.55',
      port: 8443,
    });
    const originalFp = init.caFingerprint.hex;

    const syncRes = syncTailscaleLeafCert({
      dataDir: tmpDir,
      probeOverride: {
        installed: true,
        running: true,
        tailscaleIp: '100.77.88.99',
        magicDnsName: 'hub.tail999.ts.net',
      },
    });

    assert.equal(syncRes.renewed, true);
    assert.ok(syncRes.sanIps.includes('100.77.88.99'));
    assert.ok(syncRes.sanDns.includes('hub.tail999.ts.net'));
    assert.equal(syncRes.irohRelayEligible, true);

    const reloaded = loadServerState(tmpDir);
    // Root CA SPKI pin MUST NOT change!
    assert.equal(reloaded.caFingerprint.hex, originalFp);
    const x509 = new crypto.X509Certificate(reloaded.fullchainPem);
    assert.ok(x509.subjectAltName?.includes('IP Address:100.77.88.99'));
    assert.ok(x509.subjectAltName?.includes('DNS:hub.tail999.ts.net'));
    assert.equal(reloaded.config.tailscaleOrigin, 'https://100.77.88.99:8443');

    // Second run with same Tailscale status is a no-op
    const second = syncTailscaleLeafCert({
      dataDir: tmpDir,
      probeOverride: {
        installed: true,
        running: true,
        tailscaleIp: '100.77.88.99',
        magicDnsName: 'hub.tail999.ts.net',
      },
    });
    assert.equal(second.renewed, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DERP builder enforces --verify-clients and iroh-relay eligibility rejects bare IP without MagicDNS', () => {
  const spec = buildDerperProcessSpec({
    publicIp: '203.0.113.55',
    certDir: '/var/lib/lodynest/certs',
  });
  assert.ok(spec.args.includes('--verify-clients'));
  assert.ok(spec.args.includes('--http-port=-1'));

  const derpMap = generateTailscaleDerpMapSnippet({
    publicIp: '203.0.113.55',
    leafCertSha256Hex: 'a'.repeat(64),
  }) as { derpMap: { Regions: Record<string, { Nodes: Array<{ CertName?: string; IPv4?: string }> }> } };
  assert.equal(derpMap.derpMap.Regions['901']!.Nodes[0]!.IPv4, '203.0.113.55');
  assert.equal(derpMap.derpMap.Regions['901']!.Nodes[0]!.CertName, `sha256-raw:${'a'.repeat(64)}`);

  assert.equal(isIrohRelayEligible({ publicHost: '203.0.113.55' }), false);
  assert.equal(
    isIrohRelayEligible({ publicHost: '203.0.113.55', tailscaleMagicDns: 'hub.tail.ts.net' }),
    true
  );
  assert.equal(isIrohRelayEligible({ publicHost: 'cloud.example.com' }), true);
});
