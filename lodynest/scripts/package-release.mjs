/**
 * Builds the portable LodyNest Server + CLI + Web distribution
 * (`lodynest-server-cli-<version>.tar.gz` / `.zip` and `SHA256SUMS.txt`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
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

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function copyFiltered(src, dest) {
  fs.cpSync(src, dest, {
    recursive: true,
    filter(sourcePath) {
      const base = path.basename(sourcePath);
      if (base === 'node_modules' || base === '.DS_Store' || base === 'test' || base === 'coverage') {
        return false;
      }
      if (base.endsWith('.test.ts') || base.endsWith('.test.mjs')) {
        return false;
      }
      return true;
    },
  });
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function commandExists(cmd) {
  const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
    stdio: 'ignore',
  });
  return res.status === 0;
}

const lodyRoot = resolveUpstreamLodyRoot();
const version = (getArgValue('--version') ?? readDefaultVersion()).replace(/^v/, '');
const gitSha = readGitSha(lodyRoot);
const outDir = path.resolve(getArgValue('--out-dir') ?? path.join(LODYNEST_ROOT, 'dist-release'));
const includeWebArchive = hasFlag('--include-web-archive');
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

const vendorCloudEntry = path.join(LODYNEST_ROOT, 'packages/cli/vendor-cli/index.js');
const vendorLocalEntry = path.join(LODYNEST_ROOT, 'packages/cli/vendor-cli/local/index.js');

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-release-pkg-'));

try {
  fs.mkdirSync(outDir, { recursive: true });
  const bundleName = `lodynest-server-cli-${version}`;
  const stageDir = path.join(workDir, bundleName);
  fs.mkdirSync(path.join(stageDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(stageDir, 'packages'), { recursive: true });

  const runtimePackages = [
    'pki',
    'runtime-env-shim',
    'streams-gateway',
    'blob-edge',
    'tailscale-bridge',
    'mesh-core',
    'mesh-transport',
    'mesh-daemon',
    'server',
    'cli',
    'convex-backend',
  ];

  for (const pkgName of runtimePackages) {
    const srcDir = path.join(LODYNEST_ROOT, 'packages', pkgName);
    if (fs.existsSync(srcDir)) {
      copyFiltered(srcDir, path.join(stageDir, 'packages', pkgName));
    }
  }

  fs.writeFileSync(
    path.join(stageDir, 'packages/cli/runtime-origin.json'),
    `${JSON.stringify({ defaultUpstreamBaseUrl: readUpstreamDefaultRuntimeBaseUrl(lodyRoot) }, null, 2)}\n`
  );

  // Copy deploy templates (systemd, launchd, Dockerfile, docker-compose.yml)
  const deploySrc = path.join(LODYNEST_ROOT, 'deploy');
  if (fs.existsSync(deploySrc)) {
    copyFiltered(deploySrc, path.join(stageDir, 'deploy'));
  }

  // Copy README if present
  const readmeSrc = path.join(LODYNEST_ROOT, 'README.md');
  if (fs.existsSync(readmeSrc)) {
    fs.copyFileSync(readmeSrc, path.join(stageDir, 'README.md'));
  }

  // Copy pre-built Web SPA into `<bundle>/web-dist/` (auto-detected by `lodynest server start`)
  if (webDistDir) {
    fs.cpSync(webDistDir, path.join(stageDir, 'web-dist'), { recursive: true });
  }
  // Copy pre-built Mesh Web SPA into `<bundle>/web-mesh-dist/` (auto-detected by `lodynest mesh start`)
  if (webMeshDistDir) {
    fs.cpSync(webMeshDistDir, path.join(stageDir, 'web-mesh-dist'), { recursive: true });
  }

  // Write runtime package.json (ESM) & BUILD_INFO.json
  fs.writeFileSync(
    path.join(stageDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'lodynest',
        version,
        private: true,
        type: 'module',
        engines: {
          node: '>=22.23.4 <23 || >=24.22.1 <25 || >=26.12.1 <27',
        },
        bin: {
          lodynest: './packages/cli/bin/lodynest.mjs',
        },
      },
      null,
      2
    )}\n`
  );

  const buildInfo = {
    product: 'lodynest-server-cli',
    version,
    gitSha,
    builtAt: new Date().toISOString(),
    components: {
      webSpa: Boolean(webDistDir),
      webMeshSpa: Boolean(webMeshDistDir),
      vendorCloudCli: fs.existsSync(vendorCloudEntry),
      vendorLocalCli: fs.existsSync(vendorLocalEntry),
      convexBackendSchema: fs.existsSync(path.join(stageDir, 'packages/convex-backend/convex/schema.ts')),
      convexDeployBundle: fs.existsSync(
        path.join(stageDir, 'packages/convex-backend/dist/convex-deploy-bundle.json.br')
      ),
    },
  };
  fs.writeFileSync(path.join(stageDir, 'BUILD_INFO.json'), `${JSON.stringify(buildInfo, null, 2)}\n`);

  // Create directly executable POSIX and Windows launchers
  const posixLauncher = path.join(stageDir, 'bin/lodynest');
  fs.writeFileSync(
    posixLauncher,
    `#!/usr/bin/env sh
set -eu
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
exec node "$SCRIPT_DIR/../packages/cli/bin/lodynest.mjs" "$@"
`,
    { mode: 0o755 }
  );
  fs.chmodSync(posixLauncher, 0o755);
  fs.chmodSync(path.join(stageDir, 'packages/cli/bin/lodynest.mjs'), 0o755);

  const winLauncher = path.join(stageDir, 'bin/lodynest.cmd');
  fs.writeFileSync(
    winLauncher,
    `@echo off\r\nnode "%~dp0..\\packages\\cli\\bin\\lodynest.mjs" %*\r\n`
  );

  // Live smoke test against the staged bundle
  if (!skipSmoke) {
    console.log('[package:release] Running smoke tests on staged bundle...');
    const stagedBin = path.join(stageDir, 'packages/cli/bin/lodynest.mjs');
    const verOut = execFileSync(process.execPath, [stagedBin, '--version'], { encoding: 'utf8' });
    if (!verOut.includes(version)) {
      throw new Error(`[package:release] Unexpected --version output: ${verOut}`);
    }
    const helpOut = execFileSync(process.execPath, [stagedBin, '--help'], { encoding: 'utf8' });
    if (!helpOut.includes('Server commands')) {
      throw new Error('[package:release] Unexpected --help output');
    }
    const smokeDataDir = path.join(workDir, 'smoke-server-data');
    const initOut = execFileSync(
      process.execPath,
      [stagedBin, 'server', 'init', '--public-ip', '127.0.0.1', '--port', '18443', '--data-dir', smokeDataDir],
      { encoding: 'utf8' }
    );
    if (!initOut.includes('lodynest://v1?') || !fs.existsSync(path.join(smokeDataDir, 'pki/ca.crt'))) {
      throw new Error(`[package:release] server init smoke test failed:\n${initOut}`);
    }
    console.log(`[package:release] Smoke test passed (${verOut.trim()})`);
  }

  const emittedFiles = [];

  // 1. Portable tar.gz archive
  const tarPath = path.join(outDir, `${bundleName}.tar.gz`);
  execFileSync('tar', ['-czf', tarPath, '-C', workDir, bundleName], { stdio: 'inherit' });
  emittedFiles.push(tarPath);

  // 2. Portable zip archive (cross-platform)
  const zipPath = path.join(outDir, `${bundleName}.zip`);
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -Path ${psQuote(stageDir)} -DestinationPath ${psQuote(zipPath)} -Force`,
      ],
      { stdio: 'inherit' }
    );
    emittedFiles.push(zipPath);
  } else if (commandExists('zip')) {
    execFileSync('zip', ['-r', '-q', zipPath, bundleName], { cwd: workDir, stdio: 'inherit' });
    emittedFiles.push(zipPath);
  }

  // 3. Optional standalone Web SPA tarball
  if (includeWebArchive && webDistDir) {
    const webArchiveName = `lodynest-web-spa-${version}.tar.gz`;
    const webStageDir = path.join(workDir, `lodynest-web-spa-${version}`);
    fs.cpSync(webDistDir, webStageDir, { recursive: true });
    const webTarPath = path.join(outDir, webArchiveName);
    execFileSync('tar', ['-czf', webTarPath, '-C', workDir, `lodynest-web-spa-${version}`], {
      stdio: 'inherit',
    });
    emittedFiles.push(webTarPath);
  }

  // 4. SHA256SUMS.txt
  const checksumLines = emittedFiles.map(
    (filePath) => `${sha256File(filePath)}  ${path.basename(filePath)}`
  );
  const checksumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumsPath, `${checksumLines.join('\n')}\n`, 'utf8');

  console.log('[package:release] Generated artifacts:');
  for (const filePath of emittedFiles) {
    const sizeMiB = (fs.statSync(filePath).size / (1024 * 1024)).toFixed(2);
    console.log(`  - ${path.basename(filePath)} (${sizeMiB} MiB)`);
  }
  console.log(`  - ${path.basename(checksumsPath)}`);
  console.log(`[package:release] Components: ${JSON.stringify(buildInfo.components)}`);
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
