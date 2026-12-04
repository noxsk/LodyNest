/**
 * Compiles and packages LodyNest Multi-Server Desktop (`lodynest/apps/desktop`) into
 * directly runnable installers (.dmg/.zip on macOS, NSIS .exe on Windows, .AppImage/.deb on Linux).
 *
 * Reuses upstream `Lody`'s installed `esbuild`, `electron-builder`, Electron version, and app icons
 * without modifying any upstream file or duplicating `node_modules` inside `lodynest/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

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
    const pkg = JSON.parse(fs.readFileSync(path.join(lodyRoot, 'apps/electron/package.json'), 'utf8'));
    return String(pkg.devDependencies?.electron ?? '44.9.3').replace(/^[^0-9]*/, '');
  } catch {
    return '44.9.3';
  }
}

function loadEsbuild() {
  const candidates = [
    process.env.LODYNEST_ESBUILD_PATH?.trim(),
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

const version = (getArgValue('--version') ?? readDefaultVersion()).replace(/^v/, '');
const stageOnly = hasFlag('--stage-only');
const outDir = path.resolve(getArgValue('--out-dir') ?? path.join(desktopDir, 'dist-packages'));
const explicitWebDist = getArgValue('--web-dist');

const webDistCandidates = [
  explicitWebDist ? path.resolve(explicitWebDist) : undefined,
  path.join(lodyNestRoot, 'web-dist'),
  path.join(lodyNestRoot, 'apps/web/dist'),
].filter(Boolean);
const webDistDir = webDistCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));

const distElectronDir = path.join(desktopDir, 'dist-electron');
const stageDir = path.join(desktopDir, 'dist-stage');

fs.rmSync(distElectronDir, { recursive: true, force: true });
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(distElectronDir, { recursive: true });
fs.mkdirSync(path.join(stageDir, 'dist-electron'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'build'), { recursive: true });
fs.mkdirSync(path.join(stageDir, 'web-dist'), { recursive: true });

const esbuild = loadEsbuild();

console.log(`[build:desktop] Bundling Electron main & preload (${version})...`);
esbuild.buildSync({
  entryPoints: [path.join(desktopDir, 'src/main.ts')],
  outfile: path.join(distElectronDir, 'main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron', 'node:*'],
  logLevel: 'info',
});

esbuild.buildSync({
  entryPoints: [path.join(desktopDir, 'src/preload.ts')],
  outfile: path.join(distElectronDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node:*'],
  logLevel: 'info',
});

// Stage a zero-dependency project directory for electron-builder (no `workspace:*` entries)
fs.cpSync(distElectronDir, path.join(stageDir, 'dist-electron'), { recursive: true });

if (webDistDir) {
  console.log(`[build:desktop] Embedding Web SPA from ${webDistDir}`);
  fs.cpSync(webDistDir, path.join(stageDir, 'web-dist'), { recursive: true });
} else {
  console.warn('[build:desktop] Warning: web-dist not found; packaging desktop shell without embedded local SPA.');
}

// Reuse upstream Lody app icons cleanly without duplicating binary files in git
const upstreamBuildDir = path.join(lodyRoot, 'apps/electron/build');
for (const iconFile of ['icon.icns', 'icon.ico', 'icon.png']) {
  const src = path.join(upstreamBuildDir, iconFile);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(stageDir, 'build', iconFile));
  }
}

fs.writeFileSync(
  path.join(stageDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'lodynest-desktop',
      productName: 'LodyNest',
      version,
      description: 'LodyNest multi-server & local-mode desktop client',
      homepage: 'https://github.com/noxsk/LodyNest',
      repository: 'https://github.com/noxsk/LodyNest',
      private: true,
      type: 'module',
      main: 'dist-electron/main.mjs',
      author: 'LodyNest <lodynest@users.noreply.github.com>',
    },
    null,
    2
  )}\n`
);

if (stageOnly) {
  console.log(`[build:desktop] Staged Electron app at ${stageDir} (--stage-only).`);
  process.exit(0);
}

const electronBuilderCli = findElectronBuilderCli();
const electronVersion = readUpstreamElectronVersion();

// Forward platform/arch flags (`--mac`, `--win`, `--linux`, `--arm64`, `--x64`, `--dir`)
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
