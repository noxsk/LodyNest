/**
 * `afterPack` hook for unified LodyNest Desktop (`lodynest/apps/desktop`).
 *
 * 1. Copies staged Local Mode CLI `node_modules` (including target-arch native bindings
 *    for `better-sqlite3`, `@lydell/node-pty`, `@napi-rs/keyring`, `esbuild`, and
 *    `@loro-dev/roost-node`) into `app.asar.unpacked/resources/cli/node_modules`.
 * 2. On macOS without Developer ID credentials, sanitizes external/dangling symlinks
 *    and applies ad-hoc `codesign --force --deep --sign -` + `--verify --deep --strict`.
 * 3. On Windows, verifies `locales/en-US.pak` is bundled so Chromium cannot crash on
 *    localized native UI controls.
 * 4. On same-host builds with the embedded Local Mode CLI present, runs real
 *    `ELECTRON_RUN_AS_NODE=1` smoke probes (`--help`, `roost`, `node-pty`, `better-sqlite3`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };
const SMOKE_TIMEOUT_MS = 120_000;
const DEEPSEEK_PACKAGED_ASSETS = [
  'deepseek-acp.js',
  ...['standard', 'ptc', 'minimal', 'cordis'].map((preset) =>
    path.join('deepseek-agent-presets', `${preset}.yml`)
  ),
];

function resolvePackedPaths(context) {
  const platform = context.electronPlatformName;
  const productFilename = context.packager.appInfo.productFilename;

  if (platform === 'darwin' || platform === 'mas') {
    const appPath = path.join(context.appOutDir, `${productFilename}.app`);
    const binaryPath = path.join(appPath, 'Contents', 'MacOS', productFilename);
    const resourcesDir = path.join(appPath, 'Contents', 'Resources');
    const helperExecutable = `${productFilename} Helper`;
    const cliRuntimePath = path.join(
      appPath,
      'Contents',
      'Frameworks',
      `${helperExecutable}.app`,
      'Contents',
      'MacOS',
      helperExecutable
    );
    return { appPath, binaryPath, resourcesDir, cliRuntimePath };
  }

  const executableName =
    context.packager.platformSpecificBuildOptions?.executableName ?? productFilename;
  const binaryPath = path.join(
    context.appOutDir,
    platform === 'win32' ? `${executableName}.exe` : executableName
  );
  const resourcesDir = path.join(context.appOutDir, 'resources');
  return { appPath: null, binaryPath, resourcesDir, cliRuntimePath: binaryPath };
}

function copyDirectoryDereferenced(srcDir, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.cpSync(srcDir, destDir, { recursive: true, force: true, dereference: true });
}

function runEmbeddedCliSmokeProbes({
  cliRuntimePath,
  cliEntry,
  packedRoostDir,
  upstreamRoot,
  platform,
  archName,
}) {
  if (!fs.existsSync(cliRuntimePath)) {
    throw new Error(`[lodynest-desktop-after-pack] Missing CLI runtime path: ${cliRuntimePath}`);
  }

  const helpRes = spawnSync(cliRuntimePath, [cliEntry, '--help'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: SMOKE_TIMEOUT_MS,
    windowsHide: true,
  });
  if (helpRes.error || helpRes.status !== 0) {
    const detail = [helpRes.error?.message, helpRes.stderr, helpRes.stdout]
      .filter(Boolean)
      .join('\n')
      .slice(-4000);
    throw new Error(
      `[lodynest-desktop-after-pack] Embedded Local CLI failed --help smoke (exit ${String(helpRes.status)}):\n${detail}`
    );
  }

  const roostProbeScript = path.join(upstreamRoot, 'apps/electron/scripts/roost-runtime-probe.mjs');
  if (fs.existsSync(roostProbeScript)) {
    const roostRes = spawnSync(cliRuntimePath, [roostProbeScript, packedRoostDir], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: SMOKE_TIMEOUT_MS,
      windowsHide: true,
    });
    if (roostRes.error || roostRes.status !== 0 || !roostRes.stdout.includes('roost-binding-ok')) {
      const detail = [roostRes.error?.message, roostRes.stderr, roostRes.stdout]
        .filter(Boolean)
        .join('\n')
        .slice(-4000);
      throw new Error(`[lodynest-desktop-after-pack] Roost native probe failed:\n${detail}`);
    }
  }

  const sqliteProbe = [
    `const { createRequire } = require('node:module');`,
    `const req = createRequire(${JSON.stringify(path.resolve(cliEntry))});`,
    `const Database = req('better-sqlite3');`,
    `const db = new Database(':memory:');`,
    `db.exec('CREATE TABLE t(a)');`,
    `db.prepare('INSERT INTO t VALUES (?)').run(1);`,
    `if (db.prepare('SELECT COUNT(*) AS c FROM t').get().c !== 1) throw new Error('probe query failed');`,
    `db.close();`,
    `console.log('sqlite-binding-ok');`,
  ].join('');
  const sqliteRes = spawnSync(cliRuntimePath, ['-e', sqliteProbe], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: SMOKE_TIMEOUT_MS,
    windowsHide: true,
  });
  if (
    sqliteRes.error ||
    sqliteRes.status !== 0 ||
    !sqliteRes.stdout.includes('sqlite-binding-ok')
  ) {
    const detail = [sqliteRes.error?.message, sqliteRes.stderr, sqliteRes.stdout]
      .filter(Boolean)
      .join('\n')
      .slice(-4000);
    throw new Error(`[lodynest-desktop-after-pack] better-sqlite3 probe failed:\n${detail}`);
  }

  const nodePtyProbe = [
    `const { createRequire } = require('node:module');`,
    `const os = require('node:os');`,
    `const req = createRequire(${JSON.stringify(path.resolve(cliEntry))});`,
    `const pty = req('@lydell/node-pty');`,
    `if (typeof pty.spawn !== 'function') throw new Error('node-pty spawn export missing');`,
    `const marker = 'node-pty-spawn-ok';`,
    `const isWindows = process.platform === 'win32';`,
    `const shell = isWindows ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh';`,
    `const args = isWindows ? ['/d', '/s', '/c', 'echo ' + marker] : ['-lc', 'echo ' + marker];`,
    `let output = '';`,
    `const env = { ...process.env, TERM: 'xterm-256color' };`,
    `if (!env.PATH) env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';`,
    `const term = pty.spawn(shell, args, { cwd: os.tmpdir(), env, cols: 80, rows: 24, name: 'xterm-256color' });`,
    `const timeout = setTimeout(() => { try { term.kill(); } catch {} console.error('node-pty spawn timed out'); process.exit(1); }, 15000);`,
    `term.onData((data) => { output += data; process.stdout.write(data); });`,
    `term.onExit(({ exitCode, signal }) => { clearTimeout(timeout); if (exitCode !== 0 || !output.includes(marker)) { console.error('node-pty spawn probe failed', { exitCode, signal, output }); process.exit(1); } console.log('node-pty-ok'); process.exit(0); });`,
  ].join('');
  const nodePtyRes = spawnSync(cliRuntimePath, ['-e', nodePtyProbe], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: SMOKE_TIMEOUT_MS,
    windowsHide: true,
  });
  if (
    nodePtyRes.error ||
    nodePtyRes.status !== 0 ||
    !nodePtyRes.stdout.includes('node-pty-ok')
  ) {
    const detail = [nodePtyRes.error?.message, nodePtyRes.stderr, nodePtyRes.stdout]
      .filter(Boolean)
      .join('\n')
      .slice(-4000);
    throw new Error(`[lodynest-desktop-after-pack] node-pty probe failed:\n${detail}`);
  }

  const crdtProbe = [
    `const { createRequire } = require('node:module');`,
    `const { DatabaseSync } = require('node:sqlite');`,
    `const req = createRequire(${JSON.stringify(path.resolve(cliEntry))});`,
    `const { LoroDoc } = req('loro-crdt');`,
    `const { Flock } = req('@loro-dev/flock-wasm');`,
    `const doc = new LoroDoc(); doc.getText('t').insert(0, 'ok'); doc.free();`,
    `const f = new Flock(); f.put(['k'], { v: 1 });`,
    `const sdb = new DatabaseSync(':memory:'); sdb.close();`,
    `console.log('crdt-migration-runtime-ok');`,
  ].join('');
  const crdtRes = spawnSync(cliRuntimePath, ['-e', crdtProbe], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: SMOKE_TIMEOUT_MS,
    windowsHide: true,
  });
  if (
    crdtRes.error ||
    crdtRes.status !== 0 ||
    !crdtRes.stdout.includes('crdt-migration-runtime-ok')
  ) {
    const detail = [crdtRes.error?.message, crdtRes.stderr, crdtRes.stdout]
      .filter(Boolean)
      .join('\n')
      .slice(-4000);
    throw new Error(`[lodynest-desktop-after-pack] CRDT migration runtime probe failed:\n${detail}`);
  }

  const packedCloudCliEntry = path.join(path.dirname(cliEntry), 'cloud', 'index.js');
  if (fs.existsSync(packedCloudCliEntry)) {
    const cloudHelpRes = spawnSync(cliRuntimePath, [packedCloudCliEntry, '--help'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LODY_PLATFORM: 'cloud' },
      encoding: 'utf8',
      timeout: SMOKE_TIMEOUT_MS,
      windowsHide: true,
    });
    if (cloudHelpRes.error || cloudHelpRes.status !== 0) {
      const detail = [cloudHelpRes.error?.message, cloudHelpRes.stderr, cloudHelpRes.stdout]
        .filter(Boolean)
        .join('\n')
        .slice(-4000);
      throw new Error(
        `[lodynest-desktop-after-pack] Embedded Cloud CLI failed --help smoke (exit ${String(cloudHelpRes.status)}):\n${detail}`
      );
    }
  }

  console.log(
    `[lodynest-desktop-after-pack] Embedded CLI smoke OK for ${platform}-${archName} (--help, cloud-cli, roost, sqlite, node-pty, crdt-migration)`
  );
}

export default async function afterPack(context) {
  const platform = context.electronPlatformName;
  const archName = ARCH_NAMES[context.arch];
  const { appPath, resourcesDir, cliRuntimePath } = resolvePackedPaths(context);

  const cliStagingDir = process.env.LODYNEST_CLI_STAGING_DIR?.trim();
  const upstreamRoot = process.env.LODYNEST_UPSTREAM_ROOT?.trim();
  const lodyNestRoot = process.env.LODYNEST_ROOT?.trim();

  let packedCliEntry = null;
  let packedRoostDir = null;

  if (cliStagingDir && upstreamRoot) {
    const packedCliDir = path.join(resourcesDir, 'app.asar.unpacked', 'resources', 'cli');
    packedCliEntry = path.join(packedCliDir, 'index.js');
    if (!fs.existsSync(packedCliEntry)) {
      throw new Error(
        `[lodynest-desktop-after-pack] Missing embedded Local CLI entry: ${packedCliEntry}`
      );
    }

    const missingAssets = DEEPSEEK_PACKAGED_ASSETS.filter(
      (rel) => !fs.existsSync(path.join(packedCliDir, rel))
    );
    if (missingAssets.length > 0) {
      throw new Error(
        `[lodynest-desktop-after-pack] Missing DeepSeek Harness assets: ${missingAssets.join(', ')}`
      );
    }

    const stagedNodeModulesDir = path.join(cliStagingDir, 'node_modules');
    const packedNodeModulesDir = path.join(packedCliDir, 'node_modules');
    copyDirectoryDereferenced(stagedNodeModulesDir, packedNodeModulesDir);

    process.env.LODY_CLI_STAGING_DIR = cliStagingDir;
    process.env.LODY_CLI_SOURCE_ROOT = path.join(upstreamRoot, 'apps/cli');
    const nativeDeps = await import(
      pathToFileURL(path.join(upstreamRoot, 'apps/electron/scripts/cli-native-deps.mjs')).href
    );
    const nativeTarget = {
      platform: platform === 'mas' ? 'darwin' : platform,
      arch: archName,
    };
    const packedFromStaged = (stagedPath) =>
      path.join(packedNodeModulesDir, path.relative(stagedNodeModulesDir, stagedPath));

    for (const [label, checkPath] of [
      ['better-sqlite3 binding', packedFromStaged(nativeDeps.stagedSqliteBindingPath(nativeTarget))],
      ['node-pty binding', packedFromStaged(nativeDeps.stagedNodePtyBindingPath(nativeTarget))],
      ['roost binding', packedFromStaged(nativeDeps.stagedRoostBindingPath(nativeTarget))],
    ]) {
      if (!fs.existsSync(checkPath)) {
        throw new Error(`[lodynest-desktop-after-pack] Missing ${label}: ${checkPath}`);
      }
    }
    if (platform === 'darwin' || platform === 'mas') {
      const spawnHelperPath = packedFromStaged(
        nativeDeps.stagedNodePtySpawnHelperPath(nativeTarget)
      );
      if (!fs.existsSync(spawnHelperPath)) {
        throw new Error(
          `[lodynest-desktop-after-pack] Missing node-pty spawn-helper: ${spawnHelperPath}`
        );
      }
      fs.chmodSync(spawnHelperPath, 0o755);
    }
    packedRoostDir = packedFromStaged(nativeDeps.stagedRoostDir);
    console.log(
      `[lodynest-desktop-after-pack] Copied embedded Local CLI runtime node_modules into ${packedCliDir}`
    );
  }

  if (platform === 'win32') {
    const localesDir = path.join(context.appOutDir, 'locales');
    const paks = fs.existsSync(localesDir)
      ? fs.readdirSync(localesDir).filter((name) => name.endsWith('.pak'))
      : [];
    if (!paks.includes('en-US.pak')) {
      throw new Error(
        `[lodynest-desktop-after-pack] Windows package is missing locales/en-US.pak (found: ${paks.join(', ') || 'none'}).`
      );
    }
  }

  if ((platform === 'darwin' || platform === 'mas') && process.platform === 'darwin') {
    if (!appPath || !fs.existsSync(appPath)) {
      throw new Error(`[lodynest-desktop-after-pack] Missing app bundle: ${String(appPath)}`);
    }

    if (lodyNestRoot) {
      const sanitizerPath = path.join(lodyNestRoot, 'scripts/local-desktop-after-pack.mjs');
      if (fs.existsSync(sanitizerPath)) {
        const { sanitizeBundleSymlinks } = await import(pathToFileURL(sanitizerPath).href);
        const stats = sanitizeBundleSymlinks({ appPath });
        if (stats.fixed.length > 0) {
          console.log(
            `[lodynest-desktop-after-pack] Sanitized ${stats.fixed.length} macOS bundle symlink(s) (preserved ${stats.preserved})`
          );
        }
      }
    }

    if (!process.env.CSC_LINK?.trim() && !process.env.CSC_NAME?.trim()) {
      const signResult = spawnSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
        encoding: 'utf8',
      });
      if (signResult.error || signResult.status !== 0) {
        throw new Error(
          `[lodynest-desktop-after-pack] Ad-hoc codesign failed for ${appPath}: ` +
            `${signResult.error?.message ?? signResult.stderr ?? signResult.stdout}`
        );
      }

      const verifyResult = spawnSync('codesign', ['--verify', '--deep', '--strict', appPath], {
        encoding: 'utf8',
      });
      if (verifyResult.error || verifyResult.status !== 0) {
        throw new Error(
          `[lodynest-desktop-after-pack] codesign verification failed for ${appPath}: ` +
            `${verifyResult.error?.message ?? verifyResult.stderr ?? verifyResult.stdout}`
        );
      }
      console.log(`[lodynest-desktop-after-pack] Ad-hoc signed and verified ${appPath}`);
    }
  }

  if (
    packedCliEntry &&
    packedRoostDir &&
    upstreamRoot &&
    platform !== 'mas' &&
    platform === process.platform &&
    archName === process.arch
  ) {
    runEmbeddedCliSmokeProbes({
      cliRuntimePath,
      cliEntry: packedCliEntry,
      packedRoostDir,
      upstreamRoot,
      platform,
      archName,
    });
  }
}
