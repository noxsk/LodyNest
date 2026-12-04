/**
 * Builds the zero-fork LodyNest Web SPA (`lodynest/apps/web`) into `lodynest/web-dist/`
 * (or `--out-dir <path>`), reusing upstream `Lody`'s already-installed pnpm dependencies
 * in `packages/components/node_modules` so root `pnpm-workspace.yaml` and `pnpm-lock.yaml`
 * remain 100% untouched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { LODYNEST_ROOT, resolveUpstreamLodyRoot } from './lib/upstream.mjs';

function getArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')) {
    return process.argv[idx + 1];
  }
  const prefixed = process.argv.find((arg) => arg.startsWith(`${flag}=`));
  return prefixed ? prefixed.slice(flag.length + 1) : undefined;
}

function measureDir(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = measureDir(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += fs.statSync(full).size;
    }
  }
  return { files, bytes };
}

const lodyRoot = resolveUpstreamLodyRoot();
const webAppDir = path.join(LODYNEST_ROOT, 'apps/web');
const outDir = path.resolve(getArgValue('--out-dir') ?? path.join(LODYNEST_ROOT, 'web-dist'));
const appVersion = getArgValue('--version') ?? process.env.LODYNEST_APP_VERSION;

const componentsNodeModules = path.join(lodyRoot, 'packages/components/node_modules');
const viteBin = path.join(componentsNodeModules, 'vite/bin/vite.js');

if (!fs.existsSync(viteBin)) {
  console.error(
    `[build:web] Missing upstream Vite binary at ${viteBin}.\n` +
      `Run "pnpm install --frozen-lockfile" at the repository root (${lodyRoot}) first.`
  );
  process.exit(1);
}

const webNodeModulesLink = path.join(webAppDir, 'node_modules');
let createdSymlink = false;

try {
  if (!fs.existsSync(webNodeModulesLink)) {
    fs.symlinkSync(
      componentsNodeModules,
      webNodeModulesLink,
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    createdSymlink = true;
  }

  console.log(`[build:web] Building LodyNest Web SPA -> ${outDir}`);
  execFileSync(
    process.execPath,
    ['--max-old-space-size=8192', viteBin, 'build', '--config', path.join(webAppDir, 'vite.config.ts')],
    {
      cwd: webAppDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        LODYNEST_WEB_OUT_DIR: outDir,
        ...(appVersion ? { LODYNEST_APP_VERSION: appVersion } : {}),
        LODY_UPSTREAM_DIR: lodyRoot,
        NODE_ENV: 'production',
      },
    }
  );

  const indexHtml = path.join(outDir, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    throw new Error(`[build:web] Build completed without emitting ${indexHtml}`);
  }

  const stats = measureDir(outDir);
  const sizeMiB = (stats.bytes / (1024 * 1024)).toFixed(2);
  console.log(`[build:web] Done: ${stats.files} files (${sizeMiB} MiB) in ${outDir}`);
} finally {
  if (createdSymlink) {
    fs.rmSync(webNodeModulesLink, { recursive: true, force: true });
  }
}
