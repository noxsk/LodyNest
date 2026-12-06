import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import {
  renderClientDaemonSystemdUnit,
  renderLocalDaemonLaunchdPlist,
  renderServerSystemdUnit,
} from '../src/daemon-autostart.ts';
import {
  resolveCliVersion,
  resolveDefaultWebDistDir,
  resolveDefaultWebMeshDistDir,
  resolveVendorCliEntry,
} from '../src/main.ts';

test('resolveDefaultWebDistDir discovers bundled web-dist and honors explicit/env overrides', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-webdist-test-'));
  try {
    const execDir = path.join(tmpRoot, 'bin-root');
    const siblingWebDist = path.join(execDir, 'web-dist');
    fs.mkdirSync(siblingWebDist, { recursive: true });
    fs.writeFileSync(path.join(siblingWebDist, 'index.html'), '<html>ok</html>');

    const discovered = resolveDefaultWebDistDir({
      execDir,
      cliSourceDir: path.join(tmpRoot, 'empty-cli/src'),
      env: {},
    });
    assert.equal(discovered, siblingWebDist);

    const envOverride = path.join(tmpRoot, 'custom-env-web');
    const fromEnv = resolveDefaultWebDistDir({
      execDir,
      cliSourceDir: path.join(tmpRoot, 'empty-cli/src'),
      env: { LODYNEST_WEB_DIST: envOverride },
    });
    assert.equal(fromEnv, envOverride);

    const explicitOverride = path.join(tmpRoot, 'explicit-web');
    const fromExplicit = resolveDefaultWebDistDir({
      explicitDir: explicitOverride,
      execDir,
      env: { LODYNEST_WEB_DIST: envOverride },
    });
    assert.equal(fromExplicit, explicitOverride);

    // Verify dedicated web-mesh-dist discovery for 8787 Mesh Native Web
    const siblingWebMeshDist = path.join(execDir, 'web-mesh-dist');
    fs.mkdirSync(siblingWebMeshDist, { recursive: true });
    fs.writeFileSync(path.join(siblingWebMeshDist, 'index.html'), '<html>mesh-web</html>');
    assert.equal(
      resolveDefaultWebMeshDistDir({
        execDir,
        cliSourceDir: path.join(tmpRoot, 'empty-cli/src'),
        env: {},
      }),
      siblingWebMeshDist
    );
    assert.equal(
      resolveDefaultWebMeshDistDir({
        execDir,
        cliSourceDir: path.join(tmpRoot, 'empty-cli/src'),
        env: { LODYNEST_WEB_MESH_DIST: envOverride },
      }),
      envOverride
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('resolveVendorCliEntry prefers local CLI bundle in local mode and cloud bundle in cloud mode', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-vendor-test-'));
  try {
    const cliSrcDir = path.join(tmpRoot, 'packages/cli/src');
    const cloudEntry = path.join(tmpRoot, 'packages/cli/vendor-cli/index.js');
    const localEntry = path.join(tmpRoot, 'packages/cli/vendor-cli/local/index.js');
    fs.mkdirSync(path.dirname(localEntry), { recursive: true });
    fs.mkdirSync(cliSrcDir, { recursive: true });
    fs.writeFileSync(cloudEntry, '// cloud');
    fs.writeFileSync(localEntry, '// local');

    assert.equal(
      resolveVendorCliEntry({ isCloud: true, cliSourceDir: cliSrcDir, execDir: tmpRoot, env: {} }),
      cloudEntry
    );
    assert.equal(
      resolveVendorCliEntry({ isCloud: false, cliSourceDir: cliSrcDir, execDir: tmpRoot, env: {} }),
      localEntry
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('daemon autostart templates omit node executable when standaloneBinary is true (SEA)', () => {
  const serverUnit = renderServerSystemdUnit({
    cliEntryPath: '/usr/local/bin/lodynest',
    standaloneBinary: true,
    dataDir: '/var/lib/lodynest',
  });
  assert.match(serverUnit, /ExecStart=\/usr\/local\/bin\/lodynest server start --data-dir \/var\/lib\/lodynest/);
  assert.doesNotMatch(serverUnit, /\/usr\/bin\/node/);

  const localPlist = renderLocalDaemonLaunchdPlist({
    cliEntryPath: '/usr/local/bin/lodynest',
    standaloneBinary: true,
    homeDir: '/tmp/lodynest-home',
  });
  assert.match(localPlist, /<array>\s*<string>\/usr\/local\/bin\/lodynest<\/string>\s*<string>--local<\/string>/);

  const clientUnit = renderClientDaemonSystemdUnit({
    cliEntryPath: '/usr/local/bin/lodynest',
    standaloneBinary: true,
    profile: {
      id: 'home-hub',
      name: 'Home Hub',
      publicOrigin: 'https://203.0.113.10:8443',
      caFingerprintHex: 'aa'.repeat(32),
      caFingerprintHuman: 'AA:AA',
      caCertPath: '/tmp/ca.crt',
      dataDir: '/tmp/data',
      preferTailscale: false,
      createdAt: new Date().toISOString(),
    },
  });
  assert.match(clientUnit, /ExecStart=\/usr\/local\/bin\/lodynest --headless daemon start/);
});

test('package-release.mjs builds a directly runnable tarball with working launcher and SHA256SUMS', () => {
  assert.ok(resolveCliVersion().length > 0);
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-pkg-release-test-'));
  const fakeWebDist = path.join(tmpOut, 'fake-web-dist');
  const outDir = path.join(tmpOut, 'out');
  const extractDir = path.join(tmpOut, 'extracted');
  const scriptPath = path.resolve(import.meta.dirname, '../../../scripts/package-release.mjs');
  try {
    fs.mkdirSync(fakeWebDist, { recursive: true });
    fs.writeFileSync(path.join(fakeWebDist, 'index.html'), '<!doctype html><html><body>LodyNest</body></html>');
    fs.mkdirSync(extractDir, { recursive: true });

    execFileSync(
      process.execPath,
      [
        scriptPath,
        '--version',
        '0.9.9-test.1',
        '--out-dir',
        outDir,
        '--web-dist',
        fakeWebDist,
        '--include-web-archive',
      ],
      { stdio: 'pipe' }
    );

    const tarPath = path.join(outDir, 'lodynest-server-cli-0.9.9-test.1.tar.gz');
    const webTarPath = path.join(outDir, 'lodynest-web-spa-0.9.9-test.1.tar.gz');
    const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
    assert.ok(fs.existsSync(tarPath), 'portable server+cli tarball should exist');
    assert.ok(fs.existsSync(webTarPath), 'web spa tarball should exist');
    assert.ok(fs.existsSync(sumsPath), 'SHA256SUMS.txt should exist');

    const sums = fs.readFileSync(sumsPath, 'utf8');
    assert.match(sums, /lodynest-server-cli-0\.9\.9-test\.1\.tar\.gz/);
    assert.match(sums, /lodynest-web-spa-0\.9\.9-test\.1\.tar\.gz/);

    execFileSync('tar', ['-xzf', tarPath, '-C', extractDir], { stdio: 'pipe' });
    const unpackedRoot = path.join(extractDir, 'lodynest-server-cli-0.9.9-test.1');
    const launcher = path.join(unpackedRoot, 'bin/lodynest');
    assert.ok(fs.existsSync(path.join(unpackedRoot, 'web-dist/index.html')));

    const verOutput = execFileSync(launcher, ['--version'], { encoding: 'utf8' });
    assert.match(verOutput, /lodynest 0\.9\.9-test\.1/);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
