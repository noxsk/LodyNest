import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { encodeBootstrapUri } from '../../pki/src/index.ts';
import { initServerState, loadServerState, startLodyNestGateway } from '../../server/src/index.ts';
import {
  buildUpstreamCliEnv,
  connectProfileFromBootstrapUri,
  getActiveProfile,
  removeProfile,
  selectActiveProfile,
} from '../src/index.ts';

test('end-to-end server init -> live HTTPS gateway -> client cloud connect with CA pinning and isolated profile env', async () => {
  const serverDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-e2e-srv-'));
  const clientHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-e2e-cli-'));

  initServerState({
    dataDir: serverDir,
    publicIp: '127.0.0.1',
    port: 8443,
    name: 'test-vps',
    detectTailscale: false,
  });
  const state = loadServerState(serverDir);
  const gateway = await startLodyNestGateway({
    config: state.config,
    caCertPem: state.caCertPem,
    leafKeyPem: state.leafKeyPem,
    fullchainPem: state.fullchainPem,
    caFingerprint: state.caFingerprint,
    bootstrapUri: state.bootstrapUri,
    listenHost: '127.0.0.1',
    listenPort: 0,
  });

  try {
    const liveUri = encodeBootstrapUri({
      url: gateway.origin,
      caFingerprint: state.caFingerprint,
      tailscaleUrl: `https://100.64.0.1:${gateway.port}`,
      name: 'test-vps',
    });

    const profile = await connectProfileFromBootstrapUri({
      bootstrapUri: liveUri,
      homeDir: clientHome,
    });

    assert.equal(profile.id, 'test-vps');
    assert.equal(profile.publicOrigin, gateway.origin);
    assert.equal(profile.tailscaleOrigin, `https://100.64.0.1:${gateway.port}`);
    assert.equal(fs.readFileSync(profile.caCertPath, 'utf8'), state.caCertPem);
    assert.equal(fs.existsSync(profile.dataDir), true);

    const active = getActiveProfile(clientHome);
    assert.equal(active?.id, 'test-vps');

    // Verify exact upstream CLI env injection
    const env = buildUpstreamCliEnv(profile, { LODY_MCP_HTTP_DISABLED: '1', PATH: '/usr/bin' });
    assert.equal(env.LODY_PLATFORM, 'cloud');
    assert.equal(env.LODY_DATA_DIR, profile.dataDir);
    assert.equal(env.LODY_AUTH_URL, gateway.origin);
    assert.equal(env.LODY_AUTH_SITE_URL, gateway.origin);
    assert.equal(env.LODY_SERVER_URL, gateway.origin);
    assert.equal(env.SITE_URL, gateway.origin);
    assert.equal(env.NODE_EXTRA_CA_CERTS, profile.caCertPath);
    assert.equal(env.LODY_MCP_HTTP_DISABLED, undefined);

    // Tailscale preference switch
    const tsEnv = buildUpstreamCliEnv({ ...profile, preferTailscale: true }, {});
    assert.equal(tsEnv.LODY_AUTH_URL, `https://100.64.0.1:${gateway.port}`);

    // Profile selection & removal
    assert.equal(selectActiveProfile('test-vps', clientHome).id, 'test-vps');
    assert.equal(removeProfile('test-vps', clientHome), true);
    assert.equal(getActiveProfile(clientHome), null);
  } finally {
    await gateway.close();
    fs.rmSync(serverDir, { recursive: true, force: true });
    fs.rmSync(clientHome, { recursive: true, force: true });
  }
});
