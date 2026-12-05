/**
 * Compiles `packages/convex-backend/convex/` offline into a single brotli-compressed,
 * zero-runtime-dependency Convex `deploy2/start_push` bundle (`convex-deploy-bundle.json.br`).
 *
 * Allows `lodynest server`, `lodynest host`, standalone SEA binaries, Docker images,
 * and `LodyNest` Desktop to deploy and upgrade the full 184-function Convex backend
 * automatically on first launch with ZERO `npm`, `pnpm`, `npx`, `esbuild`, or `tsc`
 * required on the user's machine.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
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

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function findConvexNodeModules(lodyRoot) {
  const candidates = [
    process.env.LODYNEST_CONVEX_NODE_MODULES?.trim(),
    path.join(LODYNEST_ROOT, 'packages/convex-backend/node_modules'),
    path.join(lodyRoot, 'apps/electron/node_modules'),
    path.join(lodyRoot, 'node_modules'),
    path.join(LODYNEST_ROOT, 'node_modules'),
  ].filter(Boolean);

  for (const dir of candidates) {
    const cli = path.join(dir, 'convex/dist/cli.bundle.cjs');
    const betterAuth = path.join(dir, 'better-auth/package.json');
    const convexBetterAuth = path.join(dir, '@convex-dev/better-auth/package.json');
    if (fs.existsSync(cli) && fs.existsSync(betterAuth) && fs.existsSync(convexBetterAuth)) {
      return { nodeModulesDir: dir, convexCliPath: cli };
    }
  }

  throw new Error(
    `[build:convex-bundle] Could not locate node_modules containing convex, better-auth, and @convex-dev/better-auth.\n` +
      `Run "pnpm install --frozen-lockfile" at ${lodyRoot} first.`
  );
}

const lodyRoot = resolveUpstreamLodyRoot();
const convexBackendDir = path.join(LODYNEST_ROOT, 'packages/convex-backend');
const defaultOutFile = path.join(convexBackendDir, 'dist/convex-deploy-bundle.json.br');
const outFile = path.resolve(getArgValue('--out') ?? defaultOutFile);
const skipTypecheck = hasFlag('--skip-typecheck');

const { nodeModulesDir, convexCliPath } = findConvexNodeModules(lodyRoot);
const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-convex-bundle-'));

try {
  fs.cpSync(path.join(convexBackendDir, 'convex'), path.join(stageDir, 'convex'), {
    recursive: true,
    filter(src) {
      const base = path.basename(src);
      return base !== '.DS_Store' && base !== '_generated';
    },
  });
  fs.copyFileSync(
    path.join(convexBackendDir, 'package.json'),
    path.join(stageDir, 'package.json')
  );
  fs.symlinkSync(
    nodeModulesDir,
    path.join(stageDir, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );

  const pushPrefix = path.join(stageDir, 'push-request');
  console.log(
    `[build:convex-bundle] Compiling packages/convex-backend (typecheck=${skipTypecheck ? 'disable' : 'enable'})...`
  );
  execFileSync(
    process.execPath,
    [
      convexCliPath,
      'deploy',
      '--url',
      'http://127.0.0.1:1',
      '--admin-key',
      'lodynest|0000000000000000',
      '--push-all-modules',
      '--write-push-request',
      pushPrefix,
      '--typecheck',
      skipTypecheck ? 'disable' : 'enable',
      '--yes',
    ],
    {
      cwd: stageDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        CONVEX_SELF_HOSTED_URL: 'http://127.0.0.1:1',
        CONVEX_SELF_HOSTED_ADMIN_KEY: 'lodynest|0000000000000000',
      },
    }
  );

  const rawPushPath = `${pushPrefix}.json`;
  if (!fs.existsSync(rawPushPath)) {
    throw new Error(`[build:convex-bundle] Convex CLI did not emit ${rawPushPath}`);
  }

  const parsed = JSON.parse(fs.readFileSync(rawPushPath, 'utf8'));
  const nodeDeps = Array.isArray(parsed.nodeDependencies) ? parsed.nodeDependencies : [];
  if (nodeDeps.length > 0) {
    throw new Error(
      `[build:convex-bundle] Expected pure-V8 Convex backend with zero Node dependencies, got: ${JSON.stringify(nodeDeps)}`
    );
  }

  // Strip placeholder adminKey and strip bulky sourceMaps so the embedded desktop/CLI bundle stays compact
  delete parsed.adminKey;
  parsed.dryRun = false;

  const stripSourceMaps = (def) => {
    if (!def || typeof def !== 'object') return;
    if (Array.isArray(def.changedModules)) {
      for (const mod of def.changedModules) {
        if (mod && typeof mod === 'object' && 'sourceMap' in mod) {
          delete mod.sourceMap;
        }
      }
    }
    if (def.schema && typeof def.schema === 'object' && 'sourceMap' in def.schema) {
      delete def.schema.sourceMap;
    }
    if (def.definition && typeof def.definition === 'object' && 'sourceMap' in def.definition) {
      delete def.definition.sourceMap;
    }
  };
  stripSourceMaps(parsed.appDefinition);
  if (Array.isArray(parsed.componentDefinitions)) {
    for (const comp of parsed.componentDefinitions) {
      stripSourceMaps(comp);
    }
  }

  const payloadJson = JSON.stringify(parsed);
  const bundleHash = crypto.createHash('sha256').update(payloadJson, 'utf8').digest('hex');

  const envelope = JSON.stringify({
    version: 1,
    bundleHash,
    builtAt: new Date().toISOString(),
    moduleCount: parsed.appDefinition?.changedModules?.length ?? 0,
    componentCount: parsed.componentDefinitions?.length ?? 0,
    pushRequest: parsed,
  });

  const compressed = zlib.brotliCompressSync(Buffer.from(envelope, 'utf8'), {
    params: {
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
      [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
    },
  });

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, compressed);

  const rawKiB = (Buffer.byteLength(envelope, 'utf8') / 1024).toFixed(1);
  const brKiB = (compressed.byteLength / 1024).toFixed(1);
  console.log(
    `[build:convex-bundle] Wrote ${outFile} (${brKiB} KiB brotli / ${rawKiB} KiB JSON, ` +
      `modules=${parsed.appDefinition?.changedModules?.length ?? 0}, components=${parsed.componentDefinitions?.length ?? 0}, ` +
      `sha256=${bundleHash.slice(0, 16)}...)`
  );
} finally {
  fs.rmSync(stageDir, { recursive: true, force: true });
}
