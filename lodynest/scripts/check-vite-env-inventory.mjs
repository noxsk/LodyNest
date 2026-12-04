import fs from 'node:fs';
import path from 'node:path';
import {
  KNOWN_UPSTREAM_VITE_VARS,
  RUNTIME_SHIMMED_VITE_VARS,
} from '../packages/runtime-env-shim/src/constants.ts';
import { getGitCommitShort, resolveUpstreamLodyRoot, walkSourceFiles } from './lib/upstream.mjs';

const lodyRoot = resolveUpstreamLodyRoot();
const commit = getGitCommitShort(lodyRoot);

const scanRoots = [
  path.join(lodyRoot, 'packages/components/src'),
  path.join(lodyRoot, 'apps/electron/src'),
];

const isProductSource = (filePath) =>
  /\.(?:[cm]?[jt]sx?)$/.test(filePath) &&
  !/\.(?:test|spec|stories)\.[cm]?[jt]sx?$/.test(filePath) &&
  !filePath.endsWith('.d.ts');

const VITE_ENV_PATTERN = /\bimport\.meta\.env\.(VITE_[A-Z0-9_]+)\b/g;

const discovered = new Map();

for (const root of scanRoots) {
  for (const file of walkSourceFiles(root, isProductSource)) {
    const content = fs.readFileSync(file, 'utf8');
    let match;
    while ((match = VITE_ENV_PATTERN.exec(content)) !== null) {
      const varName = match[1];
      const rel = path.relative(lodyRoot, file);
      if (!discovered.has(varName)) {
        discovered.set(varName, new Set());
      }
      discovered.get(varName).add(rel);
    }
  }
}

const unknown = [];
for (const [varName, files] of [...discovered.entries()].sort()) {
  if (!KNOWN_UPSTREAM_VITE_VARS.has(varName)) {
    unknown.push({ varName, files: [...files] });
  }
}

const unusedRuntimeShims = RUNTIME_SHIMMED_VITE_VARS.filter((name) => !discovered.has(name));

console.log(
  `[check:vite-env-inventory] Scanned Lody@${commit}: found ${discovered.size} distinct VITE_* variables.`
);

if (unusedRuntimeShims.length > 0) {
  console.warn(
    `[check:vite-env-inventory] Notice: runtime-shimmed vars not directly found in components/electron src (may be used in mobile/config): ${unusedRuntimeShims.join(', ')}`
  );
}

if (unknown.length > 0) {
  console.error('\n[check:vite-env-inventory] FAILED: Unknown upstream VITE_* variables detected!');
  for (const item of unknown) {
    console.error(`  - ${item.varName} (in ${item.files.join(', ')})`);
  }
  console.error(
    'Update packages/runtime-env-shim/src/constants.ts to classify each new variable before syncing.'
  );
  process.exit(1);
}

console.log('[check:vite-env-inventory] OK: All upstream VITE_* variables are accounted for.');
