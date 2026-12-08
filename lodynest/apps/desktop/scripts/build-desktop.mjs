/**
 * Compiles and packages unified dual-mode LodyNest Desktop (`lodynest/apps/desktop`)
 * into directly runnable installers (.dmg/.zip on macOS, NSIS .exe on Windows,
 * .AppImage/.deb on Linux).
 *
 * Includes BOTH:
 * - Full offline **Local Mode** (upstream Lody OSS local renderer + main + preload +
 *   embedded Local CLI daemon & native bindings, fused with LodyNest server switching)
 * - Full **Self-Hosted Cloud Mode** (SPKI-pinned Root CA verification + multi-server profiles)
 *
 * Reuses upstream `Lody`'s installed toolchain and source code strictly read-only —
 * ZERO upstream files are modified or polluted.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readUpstreamDefaultRuntimeBaseUrl } from '../../../scripts/lib/upstream.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const lodyNestRoot = path.resolve(desktopDir, '../..');
const parentRepoRoot = path.resolve(lodyNestRoot, '..');
const lodyRoot = process.env.LODY_UPSTREAM_DIR
  ? path.resolve(process.env.LODY_UPSTREAM_DIR)
  : fs.existsSync(path.join(parentRepoRoot, 'apps/electron'))
    ? parentRepoRoot
    : path.resolve(lodyNestRoot, '../Lody');

function getArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')) {
    return process.argv[idx + 1];
  }
  const prefixed = process.argv.find((arg) => arg.startsWith(`${flag}=`));
  return prefixed ? prefixed.slice(flag.length + 1) : undefined;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function readDefaultVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(lodyNestRoot, 'package.json'), 'utf8'));
    return pkg.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function readUpstreamElectronVersion() {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(lodyRoot, 'apps/electron/package.json'), 'utf8')
    );
    return String(pkg.devDependencies?.electron ?? '44.12.1').replace(/^[^0-9]*/, '');
  } catch {
    return '44.12.1';
  }
}

function loadEsbuild() {
  const candidates = [
    process.env.LODYNEST_ESBUILD_PATH?.trim(),
    path.join(lodyRoot, 'apps/electron/node_modules/esbuild/lib/main.js'),
    path.join(lodyRoot, 'apps/cli/node_modules/esbuild/lib/main.js'),
    path.join(lodyRoot, 'packages/e2ee-core/node_modules/esbuild/lib/main.js'),
    path.join(lodyRoot, 'node_modules/esbuild/lib/main.js'),
    path.join(lodyNestRoot, 'node_modules/esbuild/lib/main.js'),
  ].filter(Boolean);

  const req = createRequire(import.meta.url);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return req(candidate);
    }
  }
  return req('esbuild');
}

function findElectronViteBin() {
  const candidates = [
    process.env.LODYNEST_ELECTRON_VITE_BIN?.trim(),
    path.join(lodyRoot, 'apps/electron/node_modules/electron-vite/bin/electron-vite.js'),
    path.join(lodyRoot, 'node_modules/electron-vite/bin/electron-vite.js'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function findElectronBuilderCli() {
  const candidates = [
    process.env.LODYNEST_ELECTRON_BUILDER_CLI?.trim(),
    path.join(lodyRoot, 'apps/electron/node_modules/electron-builder/cli.js'),
    path.join(lodyRoot, 'node_modules/electron-builder/cli.js'),
    path.join(desktopDir, 'node_modules/electron-builder/cli.js'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `[build:desktop] Missing electron-builder CLI in ${lodyRoot}/apps/electron/node_modules.\n` +
      `Run "pnpm install --frozen-lockfile" at the repository root first.`
  );
}

function copyDirExcludingMaps(fromDir, toDir, excludeNames = new Set()) {
  fs.mkdirSync(toDir, { recursive: true });
  for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
    if (excludeNames.has(entry.name)) continue;
    const src = path.join(fromDir, entry.name);
    const dst = path.join(toDir, entry.name);
    if (entry.isDirectory()) {
      copyDirExcludingMaps(src, dst, excludeNames);
    } else if (!entry.name.endsWith('.map')) {
      fs.copyFileSync(src, dst);
    }
  }
}

function isolateStagedCliHostLease(cliDir, label) {
  let patchedPort = false;
  let patchedPipe = false;
  for (const entry of fs.readdirSync(cliDir)) {
    if (!entry.endsWith('.js')) continue;
    const filePath = path.join(cliDir, entry);
    if (entry.startsWith('installation-profile-')) {
      const src = fs.readFileSync(filePath, 'utf8');
      const next = src
        .replace(/localCliHostPort:\s*17789\b/g, 'localCliHostPort: 17799')
        .replace(/localCliHostPort:\s*17788\b/g, 'localCliHostPort: 17798');
      if (next !== src) {
        fs.writeFileSync(filePath, next, 'utf8');
        patchedPort = true;
      }
    } else if (entry.startsWith('local-cli-host-lease-')) {
      const src = fs.readFileSync(filePath, 'utf8');
      const next = src.replaceAll(
        '${profile.namespace}-agent-host-',
        'lodynest-${profile.namespace}-agent-host-'
      );
      if (next !== src) {
        fs.writeFileSync(filePath, next, 'utf8');
        patchedPipe = true;
      }
    }
  }
  if (!patchedPort || !patchedPipe) {
    throw new Error(
      `[build:desktop] Failed to isolate staged ${label} host lease (patchedPort=${patchedPort}, patchedPipe=${patchedPipe})`
    );
  }
}

async function buildAndStageLocalEngine({
  stageDir,
  version,
  explicitLocalCliDist,
  explicitCloudCliDist,
}) {
  const electronDir = path.join(lodyRoot, 'apps/electron');
  const electronNodeModules = path.join(electronDir, 'node_modules');
  const electronViteBin = findElectronViteBin();
  if (!electronViteBin || !fs.existsSync(electronNodeModules)) {
    throw new Error(
      `[build:desktop] Missing upstream apps/electron dependencies (${electronNodeModules}).\n` +
        `Run "pnpm install --frozen-lockfile" at ${lodyRoot} (or pass --skip-local-engine for a thin cloud-only dev shell).`
    );
  }

  // 1. Compile upstream Lody Local Mode (main + preload + renderer) fused with LodyNest hooks
  const localOutDir = path.join(stageDir, '.local-out');
  fs.rmSync(localOutDir, { recursive: true, force: true });

  const desktopNodeModulesLink = path.join(desktopDir, 'node_modules');
  const webNodeModulesLink = path.join(lodyNestRoot, 'apps/web/node_modules');
  const componentsNodeModules = path.join(lodyRoot, 'packages/components/node_modules');
  let createdDesktopLink = false;
  let createdWebLink = false;

  try {
    if (!fs.existsSync(desktopNodeModulesLink)) {
      fs.symlinkSync(
        electronNodeModules,
        desktopNodeModulesLink,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      createdDesktopLink = true;
    }
    if (!fs.existsSync(webNodeModulesLink) && fs.existsSync(componentsNodeModules)) {
      fs.symlinkSync(
        componentsNodeModules,
        webNodeModulesLink,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      createdWebLink = true;
    }

    console.log(`[build:desktop] Building embedded Local Mode runtime (electron-vite)...`);
    const inheritedNodeOptions = process.env.NODE_OPTIONS?.trim() ?? '';
    const nodeOptions = /--max[-_]old[-_]space[-_]size(?:=|\s|$)/u.test(inheritedNodeOptions)
      ? inheritedNodeOptions
      : `${inheritedNodeOptions} --max-old-space-size=8192`.trim();

    execFileSync(
      process.execPath,
      [
        electronViteBin,
        'build',
        '--config',
        path.join(desktopDir, 'electron-local.vite.config.ts'),
        '--mode',
        'oss',
      ],
      {
        cwd: electronDir,
        stdio: 'inherit',
        env: {
          ...process.env,
          NODE_OPTIONS: nodeOptions,
          LODY_UPSTREAM_DIR: lodyRoot,
          LODYNEST_LOCAL_OUT_DIR: localOutDir,
          LODYNEST_APP_VERSION: version,
          VITE_LODY_PLATFORM: 'local',
        },
      }
    );
  } finally {
    if (createdDesktopLink) {
      fs.rmSync(desktopNodeModulesLink, { recursive: true, force: true });
    }
    if (createdWebLink) {
      fs.rmSync(webNodeModulesLink, { recursive: true, force: true });
    }
  }

  // Merge compiled Local Mode outputs into stageDir/out without overwriting dispatcher index.js
  for (const file of fs.readdirSync(path.join(localOutDir, 'main'))) {
    if (file === 'index.js') continue;
    fs.cpSync(path.join(localOutDir, 'main', file), path.join(stageDir, 'out/main', file), {
      recursive: true,
    });
  }
  fs.cpSync(path.join(localOutDir, 'preload'), path.join(stageDir, 'out/preload'), {
    recursive: true,
  });
  fs.cpSync(path.join(localOutDir, 'renderer'), path.join(stageDir, 'out/renderer'), {
    recursive: true,
  });
  fs.rmSync(localOutDir, { recursive: true, force: true });

  if (!fs.existsSync(path.join(stageDir, 'out/main/local-engine.js'))) {
    throw new Error('[build:desktop] Missing compiled out/main/local-engine.js');
  }
  if (!fs.existsSync(path.join(stageDir, 'out/preload/index.js'))) {
    throw new Error('[build:desktop] Missing compiled out/preload/index.js');
  }
  if (!fs.existsSync(path.join(stageDir, 'out/renderer/index.html'))) {
    throw new Error('[build:desktop] Missing compiled out/renderer/index.html');
  }

  // 2. Stage embedded Local CLI (`resources/cli/`) + runtime native deps out-of-tree
  const localCliCandidates = [
    explicitLocalCliDist ? path.resolve(explicitLocalCliDist) : undefined,
    path.join(lodyNestRoot, 'packages/cli/vendor-cli/local'),
  ].filter(Boolean);
  let localCliDistDir = localCliCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.js')));

  if (!localCliDistDir) {
    console.log('[build:desktop] Building upstream Local CLI bundle out-of-tree...');
    execFileSync(
      process.execPath,
      [path.join(lodyNestRoot, 'scripts/build-upstream-cli.mjs'), '--mode', 'local'],
      {
        cwd: lodyNestRoot,
        stdio: 'inherit',
        env: { ...process.env, LODY_UPSTREAM_DIR: lodyRoot },
      }
    );
    localCliDistDir = path.join(lodyNestRoot, 'packages/cli/vendor-cli/local');
  }

  if (!fs.existsSync(path.join(localCliDistDir, 'index.js'))) {
    throw new Error(`[build:desktop] Missing Local CLI bundle at ${localCliDistDir}/index.js`);
  }

  const cliResourcesDir = path.join(stageDir, 'resources/cli');
  const cliNativeStagingDir = path.join(stageDir, '.cli-native-stage');
  fs.rmSync(cliResourcesDir, { recursive: true, force: true });
  fs.rmSync(cliNativeStagingDir, { recursive: true, force: true });
  copyDirExcludingMaps(localCliDistDir, cliResourcesDir);

  // Isolate LodyNest's staged Local CLI host lease endpoint (port 17799 / lodynest pipe)
  // so Official Lody OSS (17789) and LodyNest can run simultaneously with zero collision.
  isolateStagedCliHostLease(cliResourcesDir, 'Local CLI');
  console.log('[build:desktop] Isolated staged Local CLI host lease endpoint (TCP 17799 / lodynest pipe).');

  // Stage Cloud CLI alongside Local CLI (`resources/cli/cloud/`) so it shares the exact
  // same `resources/cli/node_modules/` native bindings (zero duplicate binaries!) and powers
  // Desktop Built-in Server Mode's automatic local Agent Host.
  const cloudCliCandidates = [
    explicitCloudCliDist ? path.resolve(explicitCloudCliDist) : undefined,
    path.join(lodyNestRoot, 'packages/cli/vendor-cli'),
  ].filter(Boolean);
  let cloudCliDistDir = cloudCliCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.js')));
  if (!cloudCliDistDir) {
    console.log('[build:desktop] Building upstream Cloud CLI bundle out-of-tree...');
    execFileSync(
      process.execPath,
      [path.join(lodyNestRoot, 'scripts/build-upstream-cli.mjs'), '--mode', 'cloud'],
      {
        cwd: lodyNestRoot,
        stdio: 'inherit',
        env: { ...process.env, LODY_UPSTREAM_DIR: lodyRoot },
      }
    );
    cloudCliDistDir = path.join(lodyNestRoot, 'packages/cli/vendor-cli');
  }
  if (fs.existsSync(path.join(cloudCliDistDir, 'index.js'))) {
    const cloudResourcesDir = path.join(cliResourcesDir, 'cloud');
    fs.rmSync(cloudResourcesDir, { recursive: true, force: true });
    copyDirExcludingMaps(cloudCliDistDir, cloudResourcesDir, new Set(['local', 'node_modules']));
    isolateStagedCliHostLease(cloudResourcesDir, 'Cloud CLI');
    fs.writeFileSync(
      path.join(cloudResourcesDir, 'package.json'),
      `${JSON.stringify(
        {
          name: 'lody-cloud-host-cli',
          version,
          private: true,
          type: 'module',
          main: 'index.js',
        },
        null,
        2
      )}\n`
    );
    console.log('[build:desktop] Staged embedded Cloud CLI host bundle at resources/cli/cloud/.');
  }

  const cliPkg = JSON.parse(fs.readFileSync(path.join(lodyRoot, 'apps/cli/package.json'), 'utf8'));
  fs.writeFileSync(
    path.join(cliResourcesDir, 'package.json'),
    `${JSON.stringify(
      {
        name: cliPkg.name || 'lody',
        version: cliPkg.version || version,
        private: true,
        type: 'module',
        main: 'index.js',
      },
      null,
      2
    )}\n`
  );

  // Stage CLI runtime node_modules (better-sqlite3, node-pty, roost, keyring, esbuild, etc.)
  // in a sibling staging directory so electron-builder never strips nested node_modules,
  // and `before-pack.mjs` + `after-pack.mjs` copy exact target-arch bindings cleanly.
  fs.mkdirSync(cliNativeStagingDir, { recursive: true });
  process.env.LODY_CLI_STAGING_DIR = cliNativeStagingDir;
  process.env.LODY_CLI_SOURCE_ROOT = path.join(lodyRoot, 'apps/cli');
  const nativeDeps = await import(
    pathToFileURL(path.join(lodyRoot, 'apps/electron/scripts/cli-native-deps.mjs')).href
  );
  console.log(
    `[build:desktop] Staging embedded Local CLI runtime dependencies (${process.platform}-${process.arch})...`
  );
  await nativeDeps.stageCliRuntimePackages();
  if (typeof nativeDeps.installSorbetTargetBinaries === 'function') {
    nativeDeps.installSorbetTargetBinaries({ platform: process.platform, arch: process.arch });
  }
  nativeDeps.installEmbeddedSqliteBinding({ platform: process.platform, arch: process.arch });
  nativeDeps.installEmbeddedNodePtyBinding({ platform: process.platform, arch: process.arch });
  nativeDeps.installEmbeddedKeyringBinding({ platform: process.platform, arch: process.arch });
  nativeDeps.installEmbeddedEsbuildBinary({ platform: process.platform, arch: process.arch });
  if (typeof nativeDeps.installEmbeddedNativeRepoEngineBinding === 'function') {
    nativeDeps.installEmbeddedNativeRepoEngineBinding({
      platform: process.platform,
      arch: process.arch,
    });
  }
  nativeDeps.installEmbeddedRoostBinding({ platform: process.platform, arch: process.arch });

  // Also stage `@loro-dev/flock-wasm` alongside `loro-crdt` so the packaged desktop app
  // can perform lossless bidirectional Lody <-> LodyNest CRDT migrations offline.
  const flockWasmSrc = path.join(lodyRoot, 'apps/cli/node_modules/@loro-dev/flock-wasm');
  const flockWasmDst = path.join(cliNativeStagingDir, 'node_modules/@loro-dev/flock-wasm');
  if (!fs.existsSync(flockWasmSrc)) {
    throw new Error(`[build:desktop] Missing @loro-dev/flock-wasm at ${flockWasmSrc}`);
  }
  fs.mkdirSync(path.dirname(flockWasmDst), { recursive: true });
  fs.cpSync(flockWasmSrc, flockWasmDst, { recursive: true, force: true, dereference: true });
  console.log('[build:desktop] Staged @loro-dev/flock-wasm for bidirectional Lody <-> LodyNest CRDT migration.');

  return { cliNativeStagingDir };
}

const version = (getArgValue('--version') ?? readDefaultVersion()).replace(/^v/, '');
const stageOnly = hasFlag('--stage-only');
const skipLocalEngine = hasFlag('--skip-local-engine');
const outDir = path.resolve(getArgValue('--out-dir') ?? path.join(desktopDir, 'dist-packages'));
const stageDir = path.resolve(getArgValue('--stage-dir') ?? path.join(desktopDir, 'dist-stage'));
const explicitWebDist = getArgValue('--web-dist');
const explicitWebMeshDist = getArgValue('--web-mesh-dist');
const explicitLocalCliDist = getArgValue('--local-cli-dist');
const explicitCloudCliDist = getArgValue('--cloud-cli-dist');
const explicitConvexBundle = getArgValue('--convex-bundle');

const webDistCandidates = [
  explicitWebDist ? path.resolve(explicitWebDist) : undefined,
  path.join(lodyNestRoot, 'web-dist'),
  path.join(lodyNestRoot, 'apps/web/dist'),
].filter(Boolean);
const webDistDir = webDistCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));

const webMeshDistCandidates = [
  explicitWebMeshDist ? path.resolve(explicitWebMeshDist) : undefined,
  process.env.LODYNEST_WEB_MESH_DIST_DIR?.trim()
    ? path.resolve(process.env.LODYNEST_WEB_MESH_DIST_DIR.trim())
    : undefined,
  path.join(lodyNestRoot, 'web-mesh-dist'),
  path.join(lodyNestRoot, 'apps/web-mesh/dist'),
].filter(Boolean);
const webMeshDistDir = webMeshDistCandidates.find((dir) =>
  fs.existsSync(path.join(dir, 'index.html'))
);

const convexBundleCandidates = [
  explicitConvexBundle ? path.resolve(explicitConvexBundle) : undefined,
  path.join(lodyNestRoot, 'packages/convex-backend/dist/convex-deploy-bundle.json.br'),
].filter(Boolean);
let convexBundlePath = convexBundleCandidates.find((file) => fs.existsSync(file));
if (!convexBundlePath && fs.existsSync(path.join(lodyRoot, 'apps/electron/node_modules/convex'))) {
  console.log('[build:desktop] Building pre-compiled Convex deploy bundle...');
  execFileSync(process.execPath, [path.join(lodyNestRoot, 'scripts/build-convex-bundle.mjs')], {
    cwd: lodyNestRoot,
    stdio: 'inherit',
    env: { ...process.env, LODY_UPSTREAM_DIR: lodyRoot },
  });
  convexBundlePath = path.join(lodyNestRoot, 'packages/convex-backend/dist/convex-deploy-bundle.json.br');
}

fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(path.join(stageDir, 'out/main'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'out/preload'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'out/renderer'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'resources'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'build'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'web-dist'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'web-mesh-dist'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'server'), { recursive: true });

const esbuild = loadEsbuild();

console.log(`[build:desktop] Bundling dual-mode Electron dispatcher & cloud preload (${version})...`);
esbuild.buildSync({
  entryPoints: [path.join(desktopDir, 'src/main.ts')],
  outfile: path.join(stageDir, 'out/main/index.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node:*'],
  define: {
    __LODYNEST_DEFAULT_UPSTREAM_RUNTIME_BASE_URL__: JSON.stringify(
      readUpstreamDefaultRuntimeBaseUrl(lodyRoot)
    ),
  },
  logLevel: 'info',
});

esbuild.buildSync({
  entryPoints: [path.join(desktopDir, 'src/preload.ts')],
  outfile: path.join(stageDir, 'out/preload/cloud.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node:*'],
  logLevel: 'info',
});

let cliNativeStagingDir = null;
if (!skipLocalEngine) {
  const localResult = await buildAndStageLocalEngine({
    stageDir,
    version,
    explicitLocalCliDist,
    explicitCloudCliDist,
  });
  cliNativeStagingDir = localResult.cliNativeStagingDir;
} else {
  console.log('[build:desktop] Skipping embedded Local Mode engine (--skip-local-engine).');
}

fs.copyFileSync(path.join(__dirname, 'before-pack.mjs'), path.join(stageDir, 'before-pack.mjs'));
fs.copyFileSync(path.join(__dirname, 'after-pack.mjs'), path.join(stageDir, 'after-pack.mjs'));

if (webDistDir) {
  console.log(`[build:desktop] Embedding Web SPA from ${webDistDir}`);
  fs.cpSync(webDistDir, path.join(stageDir, 'web-dist'), { recursive: true });
} else {
  console.warn('[build:desktop] Warning: web-dist not found; packaging desktop shell without embedded Web SPA.');
}

if (webMeshDistDir) {
  console.log(`[build:desktop] Embedding LodyNest Web Mesh SPA from ${webMeshDistDir}`);
  fs.cpSync(webMeshDistDir, path.join(stageDir, 'web-mesh-dist'), { recursive: true });
} else {
  console.warn('[build:desktop] Warning: web-mesh-dist not found; Mesh Web will serve Login Gate until web-mesh-dist is built.');
}

if (convexBundlePath && fs.existsSync(convexBundlePath)) {
  console.log(`[build:desktop] Embedding pre-compiled Convex deploy bundle from ${convexBundlePath}`);
  fs.copyFileSync(
    convexBundlePath,
    path.join(stageDir, 'server/convex-deploy-bundle.json.br')
  );
} else {
  console.warn('[build:desktop] Warning: convex-deploy-bundle.json.br not found; Built-in Server Mode will need a bundle path.');
}

// Copy LodyNest's canonical starry app icons (with upstream fallback if absent)
const lodyNestIconsDir = path.join(lodyNestRoot, 'assets/icons');
const upstreamBuildDir = path.join(lodyRoot, 'apps/electron/build');
for (const iconFile of ['icon.icns', 'icon.ico', 'icon.png', 'icon-mac.padded.png']) {
  const customSrc = path.join(lodyNestIconsDir, iconFile);
  const fallbackSrc = path.join(upstreamBuildDir, iconFile);
  const src = fs.existsSync(customSrc) ? customSrc : fallbackSrc;
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(stageDir, 'build', iconFile));
  }
}
for (const runtimeIconFile of ['icon.png', 'icon-mac.padded.png']) {
  const src = path.join(stageDir, 'build', runtimeIconFile);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(stageDir, 'resources', runtimeIconFile));
  }
}

// Note: no `"type": "module"` here, matching upstream `apps/electron/package.json` so
// CommonJS outputs (`out/main/*.js`, `out/preload/index.js`) load identically everywhere.
fs.writeFileSync(
  path.join(stageDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'lodynest-desktop',
      productName: 'LodyNest',
      version,
      description: 'LodyNest unified local & self-hosted cloud desktop client',
      homepage: 'https://github.com/noxsk/LodyNest',
      repository: 'https://github.com/noxsk/LodyNest',
      private: true,
      main: 'out/main/index.js',
      author: 'LodyNest <lodynest@users.noreply.github.com>',
    },
    null,
    2
  )}\n`
);

if (stageOnly) {
  console.log(`[build:desktop] Staged unified Electron app at ${stageDir} (--stage-only).`);
  process.exit(0);
}

const electronBuilderCli = findElectronBuilderCli();
const electronVersion = readUpstreamElectronVersion();

// Forward platform/arch flags (`--mac`, `--win`, `--linux`, `--arm64`, `--x64`, `--universal`, `--dir`)
const builderTargetArgs = [];
for (const flag of ['--mac', '--win', '--linux', '--arm64', '--x64', '--universal', '--dir']) {
  if (hasFlag(flag)) builderTargetArgs.push(flag);
}
if (builderTargetArgs.length === 0) {
  if (process.platform === 'darwin') builderTargetArgs.push('--mac');
  else if (process.platform === 'win32') builderTargetArgs.push('--win');
  else builderTargetArgs.push('--linux');
}

const builderArgs = [
  electronBuilderCli,
  '--projectDir',
  stageDir,
  '--config',
  path.join(desktopDir, 'electron-builder.yml'),
  `-c.electronVersion=${electronVersion}`,
  `-c.extraMetadata.version=${version}`,
  `-c.directories.output=${outDir}`,
  '--publish',
  'never',
  ...builderTargetArgs,
];

const hasSigningCreds = Boolean(process.env.CSC_LINK?.trim() || process.env.CSC_NAME?.trim());
const builderEnv = {
  ...process.env,
  ...(hasSigningCreds ? {} : { CSC_IDENTITY_AUTO_DISCOVERY: 'false' }),
  LODYNEST_UPSTREAM_ROOT: lodyRoot,
  LODYNEST_ROOT: lodyNestRoot,
  ...(cliNativeStagingDir ? { LODYNEST_CLI_STAGING_DIR: cliNativeStagingDir } : {}),
};

console.log(
  `[build:desktop] Running electron-builder (Electron ${electronVersion}, targets: ${builderTargetArgs.join(' ')}) -> ${outDir}`
);
fs.mkdirSync(outDir, { recursive: true });
execFileSync(process.execPath, builderArgs, {
  cwd: stageDir,
  stdio: 'inherit',
  env: builderEnv,
});
console.log(`[build:desktop] Finished packaging installers in ${outDir}`);
