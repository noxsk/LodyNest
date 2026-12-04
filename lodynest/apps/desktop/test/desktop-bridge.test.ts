import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeCertSpkiFingerprint,
  generatePrivateRootCa,
  generateServerLeafCert,
} from '../../../packages/pki/src/index.ts';
import type { CloudProfile } from '../../../packages/cli/src/profiles.ts';
import {
  getDesktopConnectionStateSnapshot,
  resolveDesktopLaunchContext,
  resolveDesktopProfileContext,
  verifyElectronCertWithPinnedCa,
} from '../src/profile-bridge.ts';
import { sanitizeBundleSymlinks } from '../../../scripts/local-desktop-after-pack.mjs';

test('verifyElectronCertWithPinnedCa accepts valid pinned Leaf, rejects MITM/SAN mismatch, delegates other hosts', () => {
  const ca = generatePrivateRootCa({ commonName: 'LodyNest Desktop Test CA' });
  const caFp = computeCertSpkiFingerprint(ca.certPem);
  const leaf = generateServerLeafCert({
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    commonName: '203.0.113.88',
    ips: ['203.0.113.88', '100.88.77.66'],
    dnsNames: ['hub.tail88.ts.net'],
  });

  const mitmCa = generatePrivateRootCa({ commonName: 'Evil MITM CA' });
  const mitmLeaf = generateServerLeafCert({
    caCertPem: mitmCa.certPem,
    caKeyPem: mitmCa.keyPem,
    commonName: '203.0.113.88',
    ips: ['203.0.113.88'],
  });

  const wrongSanLeaf = generateServerLeafCert({
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    commonName: '198.51.100.1',
    ips: ['198.51.100.1'],
  });

  const profile: CloudProfile = {
    id: 'homelab',
    name: 'Homelab',
    publicOrigin: 'https://203.0.113.88:8443',
    tailscaleOrigin: 'https://100.88.77.66:8443',
    caFingerprintHex: caFp.hex,
    caFingerprintHuman: caFp.humanCode,
    caCertPath: '/tmp/unused-ca.crt',
    dataDir: '/tmp/unused/data',
    preferTailscale: false,
    connectedAt: new Date().toISOString(),
  };

  // 1. Valid Leaf on public IP -> 0 (accept)
  assert.equal(
    verifyElectronCertWithPinnedCa({
      hostname: '203.0.113.88',
      leafCertPem: leaf.certPem,
      profile,
      caCertPem: ca.certPem,
    }),
    0
  );

  // 2. Valid Leaf on Tailscale IP -> 0 (accept)
  assert.equal(
    verifyElectronCertWithPinnedCa({
      hostname: '100.88.77.66',
      leafCertPem: leaf.certPem,
      profile,
      caCertPem: ca.certPem,
    }),
    0
  );

  // 3. MITM cert for same IP -> -2 (hard reject)
  assert.equal(
    verifyElectronCertWithPinnedCa({
      hostname: '203.0.113.88',
      leafCertPem: mitmLeaf.certPem,
      profile,
      caCertPem: ca.certPem,
    }),
    -2
  );

  // 4. Valid CA but wrong SAN IP -> -2 (hard reject)
  assert.equal(
    verifyElectronCertWithPinnedCa({
      hostname: '203.0.113.88',
      leafCertPem: wrongSanLeaf.certPem,
      profile,
      caCertPem: ca.certPem,
    }),
    -2
  );

  // 5. Unrelated third-party host -> -3 (delegate to Chromium OS trust store)
  assert.equal(
    verifyElectronCertWithPinnedCa({
      hostname: 'github.com',
      leafCertPem: mitmLeaf.certPem,
      profile,
      caCertPem: ca.certPem,
    }),
    -3
  );
});

test('resolveDesktopProfileContext isolates userData dir and populates single-origin runtime env', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-desktop-home-'));
  try {
    const ca = generatePrivateRootCa({ commonName: 'Desktop Context CA' });
    const caFp = computeCertSpkiFingerprint(ca.certPem);
    const profDir = path.join(homeDir, 'profiles', 'vps-1');
    fs.mkdirSync(profDir, { recursive: true });
    const caPath = path.join(profDir, 'ca.crt');
    fs.writeFileSync(caPath, ca.certPem, 'utf8');

    const store = {
      version: 1,
      activeProfileId: 'vps-1',
      profiles: [
        {
          id: 'vps-1',
          name: 'VPS 1',
          publicOrigin: 'https://203.0.113.10:8443',
          caFingerprintHex: caFp.hex,
          caFingerprintHuman: caFp.humanCode,
          caCertPath: caPath,
          dataDir: path.join(profDir, 'lody-data'),
          preferTailscale: false,
          connectedAt: new Date().toISOString(),
        },
      ],
    };
    fs.writeFileSync(path.join(homeDir, 'profiles.json'), JSON.stringify(store));

    const ctx = resolveDesktopProfileContext({ homeDir });
    assert.ok(ctx);
    assert.equal(ctx.targetOrigin, 'https://203.0.113.10:8443');
    assert.equal(ctx.targetHostname, '203.0.113.10');
    assert.equal(ctx.electronUserDataDir, path.join(profDir, 'electron-user-data'));
    assert.equal(ctx.runtimeEnv.NODE_EXTRA_CA_CERTS, caPath);
    assert.equal(ctx.runtimeEnv.VITE_CONVEX_URL, 'https://203.0.113.10:8443');
    assert.equal(ctx.runtimeEnv.VITE_LODY_PLATFORM, 'cloud');

    // Explicit --local launches serverless local mode with isolated local userData dir
    const localCtx = resolveDesktopLaunchContext({ homeDir, forceLocal: true });
    assert.equal(localCtx.mode, 'local');
    assert.equal(localCtx.electronUserDataDir, path.join(homeDir, 'local', 'electron-user-data'));
    assert.equal(localCtx.runtimeEnv.LODY_PLATFORM, 'local');
    assert.equal(localCtx.runtimeEnv.VITE_LODY_PLATFORM, 'local');
    assert.equal(localCtx.runtimeEnv.NODE_EXTRA_CA_CERTS, undefined);

    const snapshot = getDesktopConnectionStateSnapshot(homeDir);
    assert.equal(snapshot.mode, 'cloud');
    assert.equal(snapshot.profiles.length, 1);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('resolveDesktopLaunchContext defaults to seamless Local (serverless) mode when no server is configured', () => {
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-desktop-local-'));
  try {
    const ctx = resolveDesktopLaunchContext({ homeDir: emptyHome });
    assert.equal(ctx.mode, 'local');
    assert.equal(ctx.profile, null);
    assert.equal(ctx.electronUserDataDir, path.join(emptyHome, 'local', 'electron-user-data'));
    assert.equal(ctx.runtimeEnv.LODY_PLATFORM, 'local');
    assert.equal(ctx.runtimeEnv.VITE_LODY_PLATFORM, 'local');

    const snapshot = getDesktopConnectionStateSnapshot(emptyHome);
    assert.equal(snapshot.mode, 'local');
    assert.equal(snapshot.activeProfileId, null);
    assert.deepEqual(snapshot.profiles, []);
  } finally {
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }
});

test('sanitizeBundleSymlinks preserves valid internal framework symlinks and fixes external/dangling/unpacked symlinks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-bundle-symlink-'));
  try {
    const outsideFile = path.join(root, 'outside.txt');
    fs.writeFileSync(outsideFile, 'external-payload', 'utf8');

    const appPath = path.join(root, 'LodyNest Local.app');
    const fwVersionDir = path.join(appPath, 'Contents', 'Frameworks', 'Sparkle.framework', 'Versions', 'B');
    const unpackedDir = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules');
    fs.mkdirSync(fwVersionDir, { recursive: true });
    fs.mkdirSync(unpackedDir, { recursive: true });
    fs.writeFileSync(path.join(fwVersionDir, 'Sparkle'), 'binary', 'utf8');

    // 1. Valid internal framework symlink -> must be preserved
    const internalLink = path.join(appPath, 'Contents', 'Frameworks', 'Sparkle.framework', 'Versions', 'Current');
    fs.symlinkSync('B', internalLink);

    // 2. External symlink inside Frameworks -> must be materialized
    const externalLink = path.join(appPath, 'Contents', 'Frameworks', 'escaped.txt');
    fs.symlinkSync(outsideFile, externalLink);

    // 3. Dangling symlink -> must be removed
    const danglingLink = path.join(appPath, 'Contents', 'Resources', 'broken-link');
    fs.symlinkSync(path.join(root, 'does-not-exist'), danglingLink);

    // 4. Symlink inside app.asar.unpacked -> must be dereferenced
    const unpackedLink = path.join(unpackedDir, 'linked.txt');
    fs.symlinkSync(outsideFile, unpackedLink);

    const stats = sanitizeBundleSymlinks({ appPath });
    assert.equal(stats.preserved, 1);
    assert.equal(stats.fixed.length, 3);

    assert.equal(fs.lstatSync(internalLink).isSymbolicLink(), true);
    assert.equal(fs.lstatSync(externalLink).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(externalLink, 'utf8'), 'external-payload');
    assert.equal(fs.existsSync(danglingLink), false);
    assert.equal(fs.lstatSync(unpackedLink).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(unpackedLink, 'utf8'), 'external-payload');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
