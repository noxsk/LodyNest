import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeCertSpkiFingerprint,
  encodeBootstrapUri,
  generatePrivateRootCa,
  generateServerLeafCert,
} from '../../pki/src/index.ts';
import {
  buildLocalModeCliEnv,
  buildUpstreamCliEnv,
  connectProfileFromBootstrapUri,
  detectHeadlessEnvironment,
  getActiveProfile,
  headlessPairWithToken,
  headlessPasswordLogin,
  installUserDaemonUnit,
  readHeadlessAuthRecord,
  readProfilesStore,
  renderLocalDaemonLaunchdPlist,
  renderLocalDaemonSystemdUnit,
  setClientMode,
} from '../src/index.ts';

test('serverless local mode works by default with zero cloud servers and isolated data dir', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-local-mode-'));
  try {
    const store = readProfilesStore(homeDir);
    assert.equal(store.mode, 'local');
    assert.equal(getActiveProfile(homeDir), null);

    const localEnv = buildLocalModeCliEnv({
      homeDir,
      baseEnv: {
        LODY_SERVER_URL: 'https://stale.example.com',
        NODE_EXTRA_CA_CERTS: '/tmp/stale-ca.pem',
      },
      headless: true,
    });
    assert.equal(localEnv.LODY_PLATFORM, 'local');
    assert.equal(localEnv.LODY_DATA_DIR, path.join(homeDir, 'local', 'lody-data'));
    assert.equal(localEnv.LODY_SERVER_URL, undefined);
    assert.equal(localEnv.NODE_EXTRA_CA_CERTS, undefined);
    assert.equal(localEnv.BROWSER, 'none');
    assert.equal(localEnv.LODY_NO_BROWSER, '1');
    assert.equal(localEnv.LODY_HEADLESS, '1');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('detectHeadlessEnvironment identifies SSH, Linux no-DISPLAY, CI, and explicit flags accurately', () => {
  assert.equal(
    detectHeadlessEnvironment({ platform: 'linux', env: {} }),
    true
  );
  assert.equal(
    detectHeadlessEnvironment({ platform: 'linux', env: { DISPLAY: ':0' } }),
    false
  );
  assert.equal(
    detectHeadlessEnvironment({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }),
    false
  );
  assert.equal(
    detectHeadlessEnvironment({ platform: 'darwin', env: { SSH_CONNECTION: '1.2.3.4 22 5.6.7.8 22' } }),
    true
  );
  assert.equal(
    detectHeadlessEnvironment({ platform: 'darwin', env: {} }),
    false
  );
  assert.equal(
    detectHeadlessEnvironment({ platform: 'darwin', env: {}, explicitHeadless: true }),
    true
  );
});

test('headlessPasswordLogin and headlessPairWithToken authenticate over SPKI-pinned HTTPS with zero browser', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-headless-auth-'));
  const ca = generatePrivateRootCa({ commonName: 'LodyNest Headless Test CA' });
  const caFp = computeCertSpkiFingerprint(ca.certPem);
  const leaf = generateServerLeafCert({
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    commonName: '127.0.0.1',
    ips: ['127.0.0.1'],
  });

  const server = https.createServer(
    { key: leaf.keyPem, cert: leaf.fullchainPem },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<
          string,
          unknown
        >;
        if (req.url === '/api/auth/sign-up/email') {
          if (req.headers['x-lodynest-invite-code'] !== 'ln_inv_valid') {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_invite_code' }));
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': 'better-auth.session_token=sess_headless_123; Path=/; HttpOnly',
          });
          res.end(JSON.stringify({ user: { id: 'u_headless', email: body.email } }));
          return;
        }
        if (req.url === '/api/cli/api-key/create') {
          if (!String(req.headers.cookie || '').includes('sess_headless_123')) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ keyId: 'key_headless_1', token: 'ln_cli_headless_secret' }));
          return;
        }
        if (req.url === '/api/cli/machine-pairing/exchange') {
          if (body.token !== 'ln_pair_one_time') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'pairing_request_not_found' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              keyId: 'key_pair_1',
              token: 'ln_cli_paired_secret',
              userId: 'u_headless',
              workspaceId: 'ws_gpu_box',
            })
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    }
  );

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const origin = `https://127.0.0.1:${addr.port}`;

  try {
    const uri = encodeBootstrapUri({ url: origin, caFingerprint: caFp, name: 'gpu-hub' });
    const profile = await connectProfileFromBootstrapUri({ bootstrapUri: uri, homeDir });

    // 1. Headless sign-up with invite code -> receives CLI key cleanly
    const authRec = await headlessPasswordLogin({
      profile,
      email: 'ops@headless.local',
      password: 'CorrectHorseBattery99!',
      inviteCode: 'ln_inv_valid',
      machineName: 'gpu-node-01',
    });
    assert.equal(authRec.token, 'ln_cli_headless_secret');
    assert.equal(authRec.keyId, 'key_headless_1');
    assert.equal(readHeadlessAuthRecord(profile)?.token, 'ln_cli_headless_secret');

    // 2. Headless one-command pairing exchange
    const pairRec = await headlessPairWithToken({
      profile,
      pairingToken: 'ln_pair_one_time',
      machineId: 'mach_gpu_01',
      machineName: 'gpu-node-01',
    });
    assert.equal(pairRec.token, 'ln_cli_paired_secret');
    assert.equal(pairRec.workspaceId, 'ws_gpu_box');

    // 3. Switch to local (serverless) mode and back to cloud without losing saved profiles
    const localStore = setClientMode('local', { homeDir });
    assert.equal(localStore.mode, 'local');
    assert.equal(getActiveProfile(homeDir), null);
    assert.equal(localStore.profiles.length, 1);

    const backToCloud = setClientMode('cloud', { homeDir });
    assert.equal(backToCloud.mode, 'cloud');
    assert.equal(getActiveProfile(homeDir)?.id, profile.id);

    const cloudHeadlessEnv = buildUpstreamCliEnv(profile, {}, { headless: true });
    assert.equal(cloudHeadlessEnv.BROWSER, 'none');
    assert.equal(cloudHeadlessEnv.LODY_HEADLESS, '1');
    assert.equal(cloudHeadlessEnv.NODE_EXTRA_CA_CERTS, profile.caCertPath);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('local serverless daemon templates and installUserDaemonUnit work on headless machines', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-local-daemon-'));
  try {
    const systemd = renderLocalDaemonSystemdUnit({
      homeDir,
      cliEntryPath: '/opt/lodynest/packages/cli/bin/lodynest.mjs',
    });
    assert.ok(systemd.includes('--local --headless daemon start'));
    assert.ok(systemd.includes('Environment="LODY_PLATFORM=local"'));
    assert.ok(systemd.includes('Environment="BROWSER=none"'));
    assert.ok(!systemd.includes('NODE_EXTRA_CA_CERTS'));

    const plist = renderLocalDaemonLaunchdPlist({
      homeDir,
      cliEntryPath: '/opt/lodynest/packages/cli/bin/lodynest.mjs',
    });
    assert.ok(plist.includes('<string>org.lodynest.client.local</string>'));
    assert.ok(plist.includes('<key>LODY_PLATFORM</key>'));

    const installed = installUserDaemonUnit({
      platform: 'systemd',
      filename: 'lodynest-client-local.service',
      content: systemd,
      userHomeDir: homeDir,
    });
    assert.ok(fs.existsSync(installed));
    assert.ok(installed.endsWith(path.join('.config', 'systemd', 'user', 'lodynest-client-local.service')));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});
