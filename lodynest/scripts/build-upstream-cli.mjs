/**
 * Out-of-tree builder for upstream `Lody/apps/cli`.
 *
 * Supports `--mode cloud` (default), `--mode local` (serverless), or `--mode both`
 * so LodyNest's unified CLI can serve both self-hosted Cloud and serverless Local modes
 * with ZERO hardcoded deploy URLs and ZERO edits or leftover files in `../Lody`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  LODYNEST_ROOT,
  readUpstreamDefaultRuntimeBaseUrl,
  resolveUpstreamLodyRoot,
} from './lib/upstream.mjs';

const modeArgIdx = process.argv.indexOf('--mode');
const requestedMode = modeArgIdx !== -1 ? process.argv[modeArgIdx + 1] : 'cloud';
if (!['cloud', 'local', 'both'].includes(requestedMode)) {
  console.error('Usage: node scripts/build-upstream-cli.mjs [--mode cloud|local|both]');
  process.exit(1);
}

const lodyRoot = resolveUpstreamLodyRoot();
const cliDir = path.join(lodyRoot, 'apps/cli');
const cloudOutDir = path.join(LODYNEST_ROOT, 'packages/cli/vendor-cli');
const localOutDir = path.join(LODYNEST_ROOT, 'packages/cli/vendor-cli/local');
const upstreamDistDir = path.join(cliDir, 'dist');

if (!fs.existsSync(path.join(lodyRoot, 'node_modules'))) {
  console.error(
    `[build:upstream-cli] ${lodyRoot}/node_modules is not installed.\n` +
      `Run pnpm install in a dedicated build checkout of Lody first, then re-run this script.`
  );
  process.exit(1);
}

const hadExistingDist = fs.existsSync(upstreamDistDir);

function buildAndCopy(platformKind, destinationDir) {
  console.log(
    `[build:upstream-cli] Building upstream Lody CLI (LODY_PLATFORM=${platformKind}, LODY_CLI_INLINE_DEPLOY_ENV=0)...`
  );
  execFileSync('pnpm', ['--dir', cliDir, 'run', 'build'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      LODY_PLATFORM: platformKind,
      LODY_CLI_INLINE_DEPLOY_ENV: '0',
      LODY_AUTH_URL: '',
      LODY_AUTH_SITE_URL: '',
      LODY_SERVER_URL: '',
      SITE_URL: '',
    },
  });

  if (platformKind === 'cloud') {
    const preservedLocal = fs.existsSync(localOutDir)
      ? fs.mkdtempSync(path.join(LODYNEST_ROOT, '.tmp-local-cli-'))
      : null;
    if (preservedLocal) fs.cpSync(localOutDir, preservedLocal, { recursive: true });
    fs.rmSync(destinationDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destinationDir), { recursive: true });
    fs.cpSync(upstreamDistDir, destinationDir, { recursive: true });
    if (preservedLocal) {
      fs.cpSync(preservedLocal, localOutDir, { recursive: true });
      fs.rmSync(preservedLocal, { recursive: true, force: true });
    }
  } else {
    fs.rmSync(destinationDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destinationDir), { recursive: true });
    fs.cpSync(upstreamDistDir, destinationDir, { recursive: true });
  }
  console.log(`[build:upstream-cli] Copied ${platformKind} CLI bundle to ${destinationDir}.`);
}

if (requestedMode === 'cloud' || requestedMode === 'both') {
  buildAndCopy('cloud', cloudOutDir);
}
if (requestedMode === 'local' || requestedMode === 'both') {
  buildAndCopy('local', localOutDir);
}

fs.mkdirSync(cloudOutDir, { recursive: true });
fs.writeFileSync(
  path.join(cloudOutDir, 'runtime-origin.json'),
  `${JSON.stringify({ defaultUpstreamBaseUrl: readUpstreamDefaultRuntimeBaseUrl(lodyRoot) }, null, 2)}\n`
);

if (!hadExistingDist) {
  fs.rmSync(upstreamDistDir, { recursive: true, force: true });
}
console.log('[build:upstream-cli] Done (upstream Lody kept 100% clean).');
