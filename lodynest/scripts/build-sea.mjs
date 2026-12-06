/**
 * Builds a standalone zero-dependency LodyNest Single-Executable Application (SEA)
 * using esbuild + Node 26's native `--build-sea`.
 *
 * The resulting binary (`lodynest` / `lodynest.exe`) runs the full LodyNest Server
 * (HTTPS gateway, private PKI, SQLite Durable Streams, Blob Edge, Tailscale bridge)
 * AND the LodyNest Cloud/Headless CLI with ZERO Node.js installation required on the host.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  LODYNEST_ROOT,
  readUpstreamDefaultRuntimeBaseUrl,
  resolveUpstreamLodyRoot,
} from './lib/upstream.mjs';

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
    const pkg = JSON.parse(fs.readFileSync(path.join(LODYNEST_ROOT, 'package.json'), 'utf8'));
    return pkg.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function readGitSha(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function loadEsbuild(lodyRoot) {
  const candidates = [
    process.env.LODYNEST_ESBUILD_PATH?.trim(),
    path.join(lodyRoot, 'apps/cli/node_modules/esbuild/lib/main.js'),
    path.join(lodyRoot, 'packages/e2ee-core/node_modules/esbuild/lib/main.js'),
    path.join(lodyRoot, 'node_modules/esbuild/lib/main.js'),
    path.join(LODYNEST_ROOT, 'node_modules/esbuild/lib/main.js'),
  ].filter(Boolean);

  const req = createRequire(import.meta.url);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return req(candidate);
    }
  }
  try {
    return req('esbuild');
  } catch {
    throw new Error(
      `[build:sea] Could not locate "esbuild". Install root workspace dependencies ("pnpm install --frozen-lockfile") ` +
        `or set LODYNEST_ESBUILD_PATH.`
    );
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function createArchive(sourceDir, parentDir, dirName, outArchivePath, format) {
  if (format === 'zip') {
    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Compress-Archive -Path ${psQuote(sourceDir)} -DestinationPath ${psQuote(outArchivePath)} -Force`,
        ],
        { stdio: 'inherit' }
      );
    } else {
      execFileSync('zip', ['-r', '-q', outArchivePath, dirName], {
        cwd: parentDir,
        stdio: 'inherit',
      });
    }
  } else {
    execFileSync('tar', ['-czf', outArchivePath, '-C', parentDir, dirName], {
      stdio: 'inherit',
    });
  }
}

const lodyRoot = resolveUpstreamLodyRoot();
const version = (getArgValue('--version') ?? readDefaultVersion()).replace(/^v/, '');
const gitSha = readGitSha(lodyRoot);
const platformTag = `${process.platform}-${process.arch}`;
const outDir = path.resolve(getArgValue('--out-dir') ?? path.join(LODYNEST_ROOT, 'dist-release/sea'));
const createArchiveFlag = hasFlag('--archive');
const skipSmoke = hasFlag('--skip-smoke');

const explicitWebDist = getArgValue('--web-dist');
const webDistCandidates = [
  explicitWebDist ? path.resolve(explicitWebDist) : undefined,
  path.join(LODYNEST_ROOT, 'web-dist'),
  path.join(LODYNEST_ROOT, 'apps/web/dist'),
].filter(Boolean);
const webDistDir = webDistCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));

const explicitWebMeshDist = getArgValue('--web-mesh-dist');
const webMeshDistCandidates = [
  explicitWebMeshDist ? path.resolve(explicitWebMeshDist) : undefined,
  path.join(LODYNEST_ROOT, 'web-mesh-dist'),
  path.join(LODYNEST_ROOT, 'apps/web-mesh/dist'),
].filter(Boolean);
const webMeshDistDir = webMeshDistCandidates.find((dir) =>
  fs.existsSync(path.join(dir, 'index.html'))
);

const explicitConvexBundle = getArgValue('--convex-bundle');
const convexBundleCandidates = [
  explicitConvexBundle ? path.resolve(explicitConvexBundle) : undefined,
  path.join(LODYNEST_ROOT, 'packages/convex-backend/dist/convex-deploy-bundle.json.br'),
].filter(Boolean);
const convexBundlePath = convexBundleCandidates.find((file) => fs.existsSync(file));

// Verify Node binary supports `--build-sea`
const helpCheck = spawnSync(process.execPath, ['--help'], { encoding: 'utf8' });
if (!helpCheck.stdout?.includes('--build-sea')) {
  console.error(
    `[build:sea] Current Node.js (${process.version}) does not support "--build-sea".\n` +
      `Use Node.js >= 25.5 / 26.13.0 to build standalone SEA executables.`
  );
  process.exit(1);
}

const esbuild = loadEsbuild(lodyRoot);
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-sea-build-'));

try {
  fs.mkdirSync(outDir, { recursive: true });
  const cjsEntry = path.join(workDir, 'lodynest-cli.cjs');
  const mainTsPath = path.join(LODYNEST_ROOT, 'packages/cli/src/main.ts');

  console.log(`[build:sea] Bundling LodyNest CLI + Server (${version}, ${gitSha}) -> CJS...`);
  esbuild.buildSync({
    stdin: {
      contents: `import { runCli } from ${JSON.stringify(mainTsPath)};
runCli(process.argv.slice(2)).catch((error) => {
  console.error('[lodynest] ' + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
`,
      resolveDir: LODYNEST_ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    outfile: cjsEntry,
    external: ['node:*'],
    define: {
      __LODYNEST_VERSION__: JSON.stringify(version),
      __LODYNEST_GIT_SHA__: JSON.stringify(gitSha),
      __LODYNEST_DEFAULT_UPSTREAM_RUNTIME_BASE_URL__: JSON.stringify(
        readUpstreamDefaultRuntimeBaseUrl(lodyRoot)
      ),
    },
    logLevel: 'info',
  });

  const binaryName = process.platform === 'win32' ? 'lodynest.exe' : 'lodynest';
  const rawBinaryPath = path.join(outDir, `lodynest-${platformTag}${process.platform === 'win32' ? '.exe' : ''}`);
  const seaConfigPath = path.join(workDir, 'sea-config.json');
  fs.writeFileSync(
    seaConfigPath,
    JSON.stringify(
      {
        main: cjsEntry,
        executable: process.execPath,
        output: rawBinaryPath,
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
      },
      null,
      2
    )
  );

  console.log(`[build:sea] Compiling Node SEA executable -> ${rawBinaryPath}`);
  execFileSync(process.execPath, ['--build-sea', seaConfigPath], { stdio: 'inherit' });

  if (process.platform !== 'win32') {
    fs.chmodSync(rawBinaryPath, 0o755);
  }

  // On macOS, re-apply an ad-hoc signature so Apple Silicon / Gatekeeper allows local execution.
  if (process.platform === 'darwin') {
    spawnSync('codesign', ['--remove-signature', rawBinaryPath], { stdio: 'ignore' });
    execFileSync('codesign', ['--force', '--sign', '-', rawBinaryPath], { stdio: 'inherit' });
  }

  if (!skipSmoke) {
    console.log('[build:sea] Running SEA smoke tests (--version, --help, server init)...');
    const verOut = execFileSync(rawBinaryPath, ['--version'], { encoding: 'utf8' });
    if (!verOut.includes(version)) {
      throw new Error(`[build:sea] Unexpected --version output: ${verOut}`);
    }
    const helpOut = execFileSync(rawBinaryPath, ['--help'], { encoding: 'utf8' });
    if (!helpOut.includes('Server commands')) {
      throw new Error('[build:sea] Unexpected --help output');
    }
    const smokeDataDir = path.join(workDir, 'smoke-server-data');
    const initOut = execFileSync(
      rawBinaryPath,
      ['server', 'init', '--public-ip', '127.0.0.1', '--port', '18443', '--data-dir', smokeDataDir],
      { encoding: 'utf8' }
    );
    if (!initOut.includes('lodynest://v1?') || !fs.existsSync(path.join(smokeDataDir, 'pki/ca.crt'))) {
      throw new Error(`[build:sea] server init smoke test failed:\n${initOut}`);
    }
    console.log(`[build:sea] Smoke test passed (${verOut.trim()})`);
  }

  const binarySizeMiB = (fs.statSync(rawBinaryPath).size / (1024 * 1024)).toFixed(2);
  console.log(`[build:sea] Built ${path.basename(rawBinaryPath)} (${binarySizeMiB} MiB, sha256=${sha256File(rawBinaryPath).slice(0, 16)}...)`);

  if (createArchiveFlag) {
    const bundleName = `lodynest-standalone-${version}-${platformTag}`;
    const stageParent = path.join(workDir, 'stage');
    const stageDir = path.join(stageParent, bundleName);
    fs.mkdirSync(stageDir, { recursive: true });
    fs.copyFileSync(rawBinaryPath, path.join(stageDir, binaryName));
    if (process.platform !== 'win32') {
      fs.chmodSync(path.join(stageDir, binaryName), 0o755);
    }
    if (webDistDir) {
      fs.cpSync(webDistDir, path.join(stageDir, 'web-dist'), { recursive: true });
    }
    if (webMeshDistDir) {
      fs.cpSync(webMeshDistDir, path.join(stageDir, 'web-mesh-dist'), { recursive: true });
    }
    if (convexBundlePath) {
      fs.copyFileSync(convexBundlePath, path.join(stageDir, 'convex-deploy-bundle.json.br'));
    }
    fs.writeFileSync(
      path.join(stageDir, 'BUILD_INFO.json'),
      `${JSON.stringify(
        {
          product: 'lodynest-standalone',
          version,
          gitSha,
          platform: platformTag,
          nodeVersion: process.versions.node,
          builtAt: new Date().toISOString(),
          includesWebSpa: Boolean(webDistDir),
          includesConvexBundle: Boolean(convexBundlePath),
        },
        null,
        2
      )}\n`
    );
    fs.writeFileSync(
      path.join(stageDir, 'README.txt'),
      `LodyNest Standalone (${version}, ${platformTag})
=================================================

Zero-dependency native binary for LodyNest Server & Cloud/Headless CLI.

Quick start — Turn ANY machine into a LodyNest Server + Agent Host:
  ./${binaryName} host

Quick start — Dedicated VPS / Custom IP Hub:
  ./${binaryName} server init --public-ip <YOUR_PUBLIC_IP> --port 8443
  ./${binaryName} server start

${webDistDir ? 'The bundled ./web-dist/ Web SPA is auto-detected and served automatically at https://<HOST>:8443/.' : 'Pass --web-dist <path> to serve a pre-built Web SPA.'}

Quick start (Client / Headless SSH machine):
  ./${binaryName} cloud connect "lodynest://v1?..."
  ./${binaryName} cloud login --email admin@example.local --password-stdin
`
    );

    const ext = process.platform === 'win32' ? 'zip' : 'tar.gz';
    const archivePath = path.join(outDir, `${bundleName}.${ext}`);
    createArchive(stageDir, stageParent, bundleName, archivePath, ext === 'zip' ? 'zip' : 'tar.gz');
    console.log(`[build:sea] Packaged standalone archive -> ${archivePath}`);
  }
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
