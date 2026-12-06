/**
 * `beforePack` hook for unified LodyNest Desktop (`lodynest/apps/desktop`).
 *
 * When the embedded Local Mode runtime is staged (`LODYNEST_CLI_STAGING_DIR`),
 * swaps the target-arch native CLI bindings (`better-sqlite3`, `@lydell/node-pty`,
 * `@napi-rs/keyring`, `esbuild`, `@loro-dev/roost-node`) directly inside our
 * out-of-tree staging directory without writing a single file inside upstream `Lody/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };

export default async function beforePack(context) {
  const cliStagingDir = process.env.LODYNEST_CLI_STAGING_DIR?.trim();
  const upstreamRoot = process.env.LODYNEST_UPSTREAM_ROOT?.trim();
  if (!cliStagingDir || !upstreamRoot) {
    return;
  }

  const archName = ARCH_NAMES[context.arch];
  const platform =
    context.electronPlatformName === 'mas' ? 'darwin' : context.electronPlatformName;

  if (!archName || archName === 'universal') {
    throw new Error(
      `[lodynest-desktop-before-pack] Unsupported packaging arch ${String(context.arch)} for embedded Local Mode CLI bindings.`
    );
  }

  const cliNativeDepsPath = path.join(upstreamRoot, 'apps/electron/scripts/cli-native-deps.mjs');
  if (!fs.existsSync(cliNativeDepsPath)) {
    throw new Error(
      `[lodynest-desktop-before-pack] Missing upstream cli-native-deps helper: ${cliNativeDepsPath}`
    );
  }

  process.env.LODY_CLI_STAGING_DIR = cliStagingDir;
  process.env.LODY_CLI_SOURCE_ROOT = path.join(upstreamRoot, 'apps/cli');

  const nativeDeps = await import(pathToFileURL(cliNativeDepsPath).href);
  const target = { platform, arch: archName };
  console.log(
    `[lodynest-desktop-before-pack] Staging embedded Local Mode CLI native bindings for ${platform}-${archName}...`
  );
  if (typeof nativeDeps.installSorbetTargetBinaries === 'function') {
    nativeDeps.installSorbetTargetBinaries(target);
  }
  nativeDeps.installEmbeddedSqliteBinding(target);
  nativeDeps.installEmbeddedNodePtyBinding(target);
  nativeDeps.installEmbeddedKeyringBinding(target);
  nativeDeps.installEmbeddedEsbuildBinary(target);
  if (typeof nativeDeps.installEmbeddedNativeRepoEngineBinding === 'function') {
    nativeDeps.installEmbeddedNativeRepoEngineBinding(target);
  }
  nativeDeps.installEmbeddedRoostBinding(target);
}
