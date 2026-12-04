import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getGitCommitShort, LODYNEST_ROOT, resolveUpstreamLodyRoot } from './lib/upstream.mjs';

const lodyRoot = resolveUpstreamLodyRoot();
const commit = getGitCommitShort(lodyRoot);

const sha256File = (filePath) =>
  crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

const requiredPatches = ['@loro-dev__sqlite-riverrun@0.3.0.patch'];

let failed = 0;
for (const patchName of requiredPatches) {
  const upstreamPatch = path.join(lodyRoot, 'patches', patchName);
  const localPatch = path.join(LODYNEST_ROOT, 'patches', patchName);
  if (!fs.existsSync(upstreamPatch)) {
    console.error(
      `[check:upstream-patches] Upstream patch removed or renamed: ${upstreamPatch} (check if sqlite-riverrun upgraded!)`
    );
    failed++;
    continue;
  }
  if (!fs.existsSync(localPatch)) {
    console.error(`[check:upstream-patches] Local mirror patch missing: ${localPatch}`);
    failed++;
    continue;
  }
  const upstreamHash = sha256File(upstreamPatch);
  const localHash = sha256File(localPatch);
  if (upstreamHash !== localHash) {
    console.error(
      `[check:upstream-patches] Patch hash mismatch for ${patchName}:\n  upstream: ${upstreamHash}\n  local:    ${localHash}`
    );
    failed++;
  }
}

const workspaceYamlPath = path.join(lodyRoot, 'pnpm-workspace.yaml');
const workspaceYaml = fs.readFileSync(workspaceYamlPath, 'utf8');
const trackedPackages = [
  'convex',
  'better-auth',
  '@convex-dev/better-auth',
  'loro-crdt',
  '@loro-dev/streams-client',
  '@loro-dev/streams-crdt',
  'react',
  'vite',
];

const foundVersions = {};
for (const pkg of trackedPackages) {
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = workspaceYaml.match(
    new RegExp(`^\\s*['"]?${escaped}['"]?:\\s*['"]?([^'"\\s#]+)['"]?`, 'm')
  );
  foundVersions[pkg] = match ? match[1] : '(not in catalog)';
}

if (failed > 0) {
  console.error(`[check:upstream-patches] FAILED against Lody@${commit}.`);
  process.exit(1);
}

console.log(
  `[check:upstream-patches] OK against Lody@${commit}. Tracked upstream catalog versions:`
);
for (const [pkg, ver] of Object.entries(foundVersions)) {
  console.log(`  - ${pkg}: ${ver}`);
}
