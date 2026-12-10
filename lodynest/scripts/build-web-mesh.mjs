/**
 * Builds the zero-fork LodyNest Web Mesh SPA (`lodynest/apps/web-mesh`) into
 * `lodynest/web-mesh-dist/` (or `--out-dir <path>`), reusing upstream `Lody`'s
 * already-installed pnpm dependencies in `packages/components/node_modules` so
 * root `pnpm-workspace.yaml` and `pnpm-lock.yaml` remain 100% untouched.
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
const webMeshDir = path.join(LODYNEST_ROOT, 'apps/web-mesh');
const outDir = path.resolve(
  getArgValue('--out-dir') ??
    process.env.LODYNEST_WEB_MESH_OUT_DIR ??
    path.join(LODYNEST_ROOT, 'web-mesh-dist')
);
const appVersion = getArgValue('--version') ?? process.env.LODYNEST_APP_VERSION;

const componentsNodeModules = path.join(lodyRoot, 'packages/components/node_modules');
const viteBin = path.join(componentsNodeModules, 'vite/bin/vite.js');

if (!fs.existsSync(viteBin)) {
  console.error(
    `[build:web-mesh] Missing upstream Vite binary at ${viteBin}.\n` +
      `Run "pnpm install --frozen-lockfile" at the repository root (${lodyRoot}) first.`
  );
  process.exit(1);
}

const symlinkTargets = [
  path.join(webMeshDir, 'node_modules'),
  path.join(LODYNEST_ROOT, 'apps/web/node_modules'),
  path.join(LODYNEST_ROOT, 'apps/desktop/node_modules'),
];
const createdSymlinks = [];

try {
  for (const linkPath of symlinkTargets) {
    if (!fs.existsSync(linkPath)) {
      fs.symlinkSync(
        componentsNodeModules,
        linkPath,
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      createdSymlinks.push(linkPath);
    }
  }

  console.log(`[build:web-mesh] Building LodyNest Web Mesh SPA -> ${outDir}`);
  execFileSync(
    process.execPath,
    ['--max-old-space-size=8192', viteBin, 'build', '--config', path.join(webMeshDir, 'vite.config.ts')],
    {
      cwd: webMeshDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        LODYNEST_WEB_MESH_OUT_DIR: outDir,
        ...(appVersion ? { LODYNEST_APP_VERSION: appVersion } : {}),
        LODY_UPSTREAM_DIR: lodyRoot,
        NODE_ENV: 'production',
      },
    }
  );

  const indexHtml = path.join(outDir, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    throw new Error(`[build:web-mesh] Build completed without emitting ${indexHtml}`);
  }

  // Guard against upstream seam modules leaking into the Web Mesh bundle (e.g. Vite resolveId bypass).
  const assetsDir = path.join(outDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    const leaked = fs
      .readdirSync(assetsDir)
      .filter((name) =>
        /^(?:electron-ipc-client|local-platform-provider|local-probe|local-loro-data-plane-connection)-.*\.js$/.test(
          name
        )
      );
    if (leaked.length > 0) {
      throw new Error(
        `[build:web-mesh] Refusing build: upstream runtime seam module(s) leaked into bundle: ${leaked.join(', ')}`
      );
    }
  }

  const stats = measureDir(outDir);
  const sizeMiB = (stats.bytes / (1024 * 1024)).toFixed(2);
  console.log(`[build:web-mesh] Done: ${stats.files} files (${sizeMiB} MiB) in ${outDir}`);
} finally {
  for (const linkPath of createdSymlinks) {
    fs.rmSync(linkPath, { recursive: true, force: true });
  }
}
