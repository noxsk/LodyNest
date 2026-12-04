/**
 * Zero-upstream-edit `afterPack` wrapper for packaging `LodyNest Local` (`apps/electron`)
 * on macOS without Apple Developer ID credentials.
 *
 * macOS `codesign --verify --deep --strict` (invoked by upstream `adHocSignAfterPack`)
 * fails with `invalid destination for symbolic link in bundle` whenever any symlink inside
 * the `.app` bundle is dangling or resolves outside the `.app` container (for example,
 * pnpm workspace/store symlinks carried into `app.asar.unpacked` or copied directories).
 *
 * This wrapper sanitizes invalid/unpacked symlinks (while preserving valid internal macOS
 * framework symlinks such as `Electron Framework.framework` and `Sparkle.framework`),
 * then delegates cleanly to upstream `apps/electron/scripts/eb-after-pack.mjs`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const lodyRoot = path.resolve(__dirname, '../..');
const upstreamAfterPackPath = path.join(lodyRoot, 'apps/electron/scripts/eb-after-pack.mjs');
const stagedCliNodeModulesDir = path.join(lodyRoot, 'apps/electron/resources/cli/node_modules');

function isInsideDir(candidatePath, rootDir) {
  return candidatePath === rootDir || candidatePath.startsWith(`${rootDir}${path.sep}`);
}

function replaceSymlinkWithTargetCopy(linkPath, targetPath) {
  const linkParentReal = fs.realpathSync(path.dirname(linkPath));
  fs.rmSync(linkPath, { force: true });

  if (!targetPath || !fs.existsSync(targetPath)) {
    return 'removed';
  }

  const targetReal = fs.realpathSync(targetPath);
  // Guard against recursive directory cycle (symlink pointing to an ancestor of itself).
  if (isInsideDir(linkParentReal, targetReal)) {
    return 'removed-cycle';
  }

  const stat = fs.statSync(targetReal);
  if (stat.isDirectory()) {
    fs.cpSync(targetReal, linkPath, { recursive: true, dereference: true });
  } else {
    fs.copyFileSync(targetReal, linkPath);
    fs.chmodSync(linkPath, stat.mode);
  }
  return 'materialized';
}

function walkAndSanitize(currentDir, options, stats) {
  if (!fs.existsSync(currentDir)) return;
  let entries;
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const entryPath = path.join(currentDir, entry.name);
    if (entry.isSymbolicLink()) {
      const rawTarget = fs.readlinkSync(entryPath);
      const resolvedTarget = path.resolve(path.dirname(entryPath), rawTarget);
      const targetExists = fs.existsSync(resolvedTarget);

      if (options.forceDereference) {
        const action = replaceSymlinkWithTargetCopy(entryPath, targetExists ? resolvedTarget : null);
        stats.fixed.push({ path: entryPath, target: rawTarget, action, reason: 'dereference-root' });
        if (action === 'materialized' && fs.existsSync(entryPath) && fs.statSync(entryPath).isDirectory()) {
          walkAndSanitize(entryPath, options, stats);
        }
        continue;
      }

      if (!targetExists) {
        replaceSymlinkWithTargetCopy(entryPath, null);
        stats.fixed.push({ path: entryPath, target: rawTarget, action: 'removed', reason: 'dangling' });
        continue;
      }

      const targetReal = fs.realpathSync(resolvedTarget);
      if (!isInsideDir(targetReal, options.bundleRealPath)) {
        const action = replaceSymlinkWithTargetCopy(entryPath, targetReal);
        stats.fixed.push({ path: entryPath, target: rawTarget, action, reason: 'outside-bundle' });
        if (action === 'materialized' && fs.existsSync(entryPath) && fs.statSync(entryPath).isDirectory()) {
          walkAndSanitize(entryPath, options, stats);
        }
      } else if (path.isAbsolute(rawTarget)) {
        const relTarget = path.relative(path.dirname(entryPath), targetReal);
        fs.rmSync(entryPath, { force: true });
        fs.symlinkSync(relTarget, entryPath);
        stats.fixed.push({ path: entryPath, target: rawTarget, action: `relativized:${relTarget}`, reason: 'absolute-internal' });
      } else {
        stats.preserved += 1;
      }
      continue;
    }

    if (entry.isDirectory()) {
      walkAndSanitize(entryPath, options, stats);
    }
  }
}

/**
 * Sanitizes symlinks inside a macOS `.app` bundle (and optional staging directories)
 * so `codesign --verify --deep --strict` never fails with `invalid destination for symbolic link`.
 */
export function sanitizeBundleSymlinks({ appPath, dereferenceRoots = [] }) {
  const stats = { preserved: 0, fixed: [] };

  for (const dir of dereferenceRoots) {
    if (dir && fs.existsSync(dir)) {
      walkAndSanitize(dir, { forceDereference: true, bundleRealPath: null }, stats);
    }
  }

  if (appPath && fs.existsSync(appPath)) {
    const bundleRealPath = fs.realpathSync(appPath);
    const unpackedDir = path.join(bundleRealPath, 'Contents', 'Resources', 'app.asar.unpacked');
    if (fs.existsSync(unpackedDir)) {
      walkAndSanitize(unpackedDir, { forceDereference: true, bundleRealPath }, stats);
    }
    walkAndSanitize(path.join(bundleRealPath, 'Contents'), { forceDereference: false, bundleRealPath }, stats);
  }

  return stats;
}

export default async function afterPack(context) {
  const platform = context.electronPlatformName;
  if (platform === 'darwin' || platform === 'mas') {
    const productFilename = context.packager.appInfo.productFilename;
    const appPath = path.join(context.appOutDir, `${productFilename}.app`);
    const stats = sanitizeBundleSymlinks({
      appPath,
      dereferenceRoots: [stagedCliNodeModulesDir],
    });
    if (stats.fixed.length > 0) {
      console.log(
        `[lodynest-after-pack] Sanitized ${stats.fixed.length} macOS bundle symlink(s) (preserved ${stats.preserved} internal framework symlinks):`
      );
      for (const item of stats.fixed.slice(0, 25)) {
        console.log(`  - [${item.reason}/${item.action}] ${item.path} -> ${item.target}`);
      }
      if (stats.fixed.length > 25) {
        console.log(`  ... and ${stats.fixed.length - 25} more`);
      }
    }
  }

  const { default: upstreamAfterPack } = await import(pathToFileURL(upstreamAfterPackPath).href);
  await upstreamAfterPack(context);
}
