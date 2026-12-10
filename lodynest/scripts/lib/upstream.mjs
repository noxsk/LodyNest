import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LODYNEST_ROOT = path.resolve(__dirname, '../..');

export function resolveUpstreamLodyRoot() {
  const configured = process.env.LODY_UPSTREAM_DIR?.trim();
  if (configured) {
    const explicit = path.resolve(configured);
    if (!fs.existsSync(path.join(explicit, 'package.json'))) {
      throw new Error(`Upstream Lody root not found at LODY_UPSTREAM_DIR=${explicit}.`);
    }
    return explicit;
  }

  // Default inside `snwct/LodyNest` fork: `lodynest/` sits directly under the fork root (`..`).
  const parentRepo = path.resolve(LODYNEST_ROOT, '..');
  if (fs.existsSync(path.join(parentRepo, 'packages/cloud-api/src/index.ts'))) {
    return parentRepo;
  }

  // Fallback for standalone sibling checkouts (`../Lody`).
  const sibling = path.resolve(LODYNEST_ROOT, '../Lody');
  if (fs.existsSync(path.join(sibling, 'packages/cloud-api/src/index.ts'))) {
    return sibling;
  }

  throw new Error(
    `Upstream Lody tree not found at ${parentRepo} or ${sibling}. Set LODY_UPSTREAM_DIR explicitly.`
  );
}

export function readUpstreamDefaultRuntimeBaseUrl(lodyRoot = resolveUpstreamLodyRoot()) {
  const sourcePath = path.join(lodyRoot, 'packages/platform/src/runtime-artifacts.ts');
  const content = fs.readFileSync(sourcePath, 'utf8');
  const match = /DEFAULT_RUNTIME_ARTIFACTS_BASE_URL\s*=\s*['"]([^'"]+)['"]/u.exec(content);
  if (!match?.[1]) {
    throw new Error(
      `Could not locate DEFAULT_RUNTIME_ARTIFACTS_BASE_URL in ${sourcePath}.`
    );
  }
  return match[1].replace(/\/+$/u, '');
}

export function getGitCommitShort(repoRoot) {
  try {
    return execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unknown';
  }
}

export function walkSourceFiles(dir, predicate) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && predicate(fullPath)) {
        results.push(fullPath);
      }
    }
  }
  return results.sort();
}
