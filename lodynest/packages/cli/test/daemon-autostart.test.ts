import assert from 'node:assert/strict';
import test from 'node:test';
import {
  renderClientDaemonLaunchdPlist,
  renderClientDaemonSystemdUnit,
  renderServerLaunchdPlist,
  renderServerSystemdUnit,
} from '../src/daemon-autostart.ts';
import type { CloudProfile } from '../src/profiles.ts';

const SAMPLE_PROFILE: CloudProfile = {
  id: 'vps-prod',
  name: 'VPS Prod',
  publicOrigin: 'https://203.0.113.10:8443',
  tailscaleOrigin: 'https://100.64.10.20:8443',
  preferTailscale: false,
  caFingerprintHex: 'a'.repeat(64),
  caFingerprintHuman: 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA',
  caCertPath: '/Users/dev/.lodynest/profiles/vps-prod/ca.crt',
  dataDir: '/Users/dev/.lodynest/profiles/vps-prod/lody-data',
  connectedAt: '2026-12-04T00:00:00.000Z',
};

test('client daemon systemd & launchd templates preserve NODE_EXTRA_CA_CERTS, LODY_DATA_DIR, and single-origin URLs', () => {
  const systemd = renderClientDaemonSystemdUnit({
    profile: SAMPLE_PROFILE,
    nodePath: '/usr/local/bin/node',
    cliEntryPath: '/opt/lodynest/packages/cli/bin/lodynest.mjs',
  });
  assert.ok(systemd.includes('Environment="NODE_EXTRA_CA_CERTS=/Users/dev/.lodynest/profiles/vps-prod/ca.crt"'));
  assert.ok(systemd.includes('Environment="LODY_DATA_DIR=/Users/dev/.lodynest/profiles/vps-prod/lody-data"'));
  assert.ok(systemd.includes('Environment="LODY_SERVER_URL=https://203.0.113.10:8443"'));
  assert.ok(systemd.includes('Environment="LODY_AUTH_SITE_URL=https://203.0.113.10:8443"'));
  assert.ok(!systemd.includes('LODY_MCP_HTTP_DISABLED=1'));

  const plist = renderClientDaemonLaunchdPlist({
    profile: SAMPLE_PROFILE,
    nodePath: '/usr/local/bin/node',
    cliEntryPath: '/opt/lodynest/packages/cli/bin/lodynest.mjs',
  });
  assert.ok(plist.includes('<string>org.lodynest.client.vps-prod</string>'));
  assert.ok(plist.includes('<key>NODE_EXTRA_CA_CERTS</key>'));
  assert.ok(plist.includes('<string>/Users/dev/.lodynest/profiles/vps-prod/ca.crt</string>'));
  assert.ok(plist.includes('<key>LODY_DATA_DIR</key>'));
});

test('server systemd & launchd templates include --enable-derp and server data dir', () => {
  const unit = renderServerSystemdUnit({
    cliEntryPath: '/opt/lodynest/packages/cli/bin/lodynest.mjs',
    dataDir: '/var/lib/lodynest',
    enableDerp: true,
    user: 'lodynest',
  });
  assert.ok(unit.includes('User=lodynest'));
  assert.ok(unit.includes('server start --data-dir /var/lib/lodynest --enable-derp'));
  assert.ok(unit.includes('After=network-online.target tailscaled.service'));

  const plist = renderServerLaunchdPlist({
    cliEntryPath: '/opt/lodynest/packages/cli/bin/lodynest.mjs',
    dataDir: '/var/lib/lodynest',
  });
  assert.ok(plist.includes('<string>org.lodynest.server</string>'));
  assert.ok(plist.includes('<string>/var/lib/lodynest</string>'));
});
