import fs from 'node:fs';
import path, { resolve } from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import stylex from '@stylexjs/unplugin';
import { lodyRuntimeEnvShimPlugin } from '../../packages/runtime-env-shim/src/index.ts';
import { componentsStylexOptions } from '../../../packages/components/stylex-options';
import {
  loroCrdtBundlerAlias,
  loroCrdtWasmUrlWorkaround,
} from '../../../packages/components/vite-wasm-workarounds';
import {
  isMermaidRuntimeDependency,
  rendererBundleAliases,
} from '../../../packages/components/vite-renderer-bundle-aliases';
import { emojibaseAssetsPlugin } from '../../../packages/components/vite-emojibase-assets';
import { mermaidLazyBoundaryGuardPlugin } from '../../../packages/components/vite-mermaid-lazy-boundary-guard';
import { bootShellPlugin } from '../../../packages/components/vite-boot-shell';
import { preservePdfWorkerExports } from '../../../packages/components/vite-pdf-worker';
import { transformUpstreamDesktopSettingsModal } from './src/selfhost-settings-tabs-policy.ts';
import { transformUpstreamAddLocalProjectDialog } from './src/selfhost-native-folder-picker-policy.ts';

const webDir = path.dirname(fileURLToPath(import.meta.url));
const lodyNestRoot = resolve(webDir, '../..');
const parentRepoRoot = resolve(lodyNestRoot, '..');
const lodyRoot = process.env.LODY_UPSTREAM_DIR
  ? resolve(process.env.LODY_UPSTREAM_DIR)
  : fs.existsSync(resolve(parentRepoRoot, 'packages/components'))
    ? parentRepoRoot
    : resolve(lodyNestRoot, '../Lody');
const componentsDir = resolve(lodyRoot, 'packages/components');
const clientE2eeDir = resolve(lodyRoot, 'packages/client-e2ee');

function getGitCommitHash(dir: string): string {
  try {
    return execSync('git rev-parse HEAD', { cwd: dir }).toString().trim().slice(0, 8);
  } catch {
    return 'unknown';
  }
}

function getAppVersion(): string {
  try {
    const manifest = JSON.parse(fs.readFileSync(resolve(lodyRoot, 'apps/cli/package.json'), 'utf8')) as {
      version?: string;
    };
    return manifest.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * Intercepts both `@/...` and relative `./about-setting` / `./login-page` imports
 * inside upstream `packages/components` so LodyNest's native UI fusion applies
 * everywhere without modifying a single upstream file.
 */
function lodynestNativeFusionPlugin(): Plugin {
  const upstreamLogin = resolve(componentsDir, 'src/components/login-page.tsx');
  const upstreamAbout = resolve(componentsDir, 'src/components/settings/about-setting.tsx');
  const upstreamSettingsTabs = resolve(componentsDir, 'src/components/settings/settings-tabs.tsx');
  const upstreamSettingsCode = resolve(componentsDir, 'src/components/settings/settings-code.ts');
  const upstreamDesktopSettingsModal = resolve(
    componentsDir,
    'src/components/settings/desktop-settings-modal.tsx'
  );
  const selfhostLogin = resolve(webDir, 'src/selfhost-login-page.tsx');
  const selfhostAbout = resolve(webDir, 'src/selfhost-about-setting.tsx');
  const selfhostSettingsTabs = resolve(webDir, 'src/selfhost-settings-tabs.tsx');
  const selfhostSettingsCode = resolve(webDir, 'src/selfhost-settings-code.ts');
  const selfhostDesktopSettingsModal = resolve(webDir, 'src/selfhost-desktop-settings-modal.tsx');
  const selfhostServerSetting = resolve(webDir, 'src/selfhost-server-setting.tsx');
  const selfhostMeshSetting = resolve(webDir, 'src/selfhost-mesh-setting.tsx');
  const selfhostMigrationSetting = resolve(webDir, 'src/selfhost-migration-setting.tsx');
  const upstreamAddLocalProjectDialog = resolve(
    componentsDir,
    'src/components/local-projects/add-local-project-dialog.tsx'
  );
  const selfhostNativeFolderPicker = resolve(webDir, 'src/selfhost-native-folder-picker.tsx');
  const upstreamMachinePairingDialog = resolve(
    componentsDir,
    'src/components/chat/machine-pairing-dialog.tsx'
  );
  const selfhostMachinePairingDialog = resolve(webDir, 'src/selfhost-machine-pairing-dialog.tsx');
  const upstreamDaemonInstallation = resolve(componentsDir, 'src/lib/daemon-installation.ts');
  const selfhostDaemonInstallation = resolve(webDir, 'src/selfhost-daemon-installation.ts');

  const wrapperFiles = new Set([
    selfhostLogin,
    selfhostAbout,
    selfhostSettingsTabs,
    selfhostSettingsCode,
    selfhostDesktopSettingsModal,
    selfhostServerSetting,
    selfhostMeshSetting,
    selfhostMigrationSetting,
    selfhostNativeFolderPicker,
    selfhostMachinePairingDialog,
    selfhostDaemonInstallation,
  ]);

  return {
    name: 'lodynest-native-fusion-overrides',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null;
      // Preserve explicit `@lody-upstream/...` imports from our wrapper itself.
      if (source.startsWith('@lody-upstream/')) return null;
      const cleanImporter = path.resolve(importer.split('?')[0]!);
      if (wrapperFiles.has(cleanImporter)) {
        return null;
      }

      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const rawCleanId = resolved.id.split('?')[0] ?? '';
      if (!rawCleanId || rawCleanId.startsWith('\0')) return null;
      const cleanId = path.resolve(rawCleanId);
      if (cleanId === upstreamLogin) return selfhostLogin;
      if (cleanId === upstreamAbout) return selfhostAbout;
      if (cleanId === upstreamSettingsTabs) return selfhostSettingsTabs;
      if (cleanId === upstreamSettingsCode) return selfhostSettingsCode;
      if (cleanId === upstreamDesktopSettingsModal) return selfhostDesktopSettingsModal;
      if (cleanId === upstreamMachinePairingDialog) return selfhostMachinePairingDialog;
      if (cleanId === upstreamDaemonInstallation) return selfhostDaemonInstallation;
      return null;
    },
    transform(code, id) {
      const cleanId = path.resolve(id.split('?')[0]!);
      if (cleanId === upstreamDesktopSettingsModal) {
        return {
          code: transformUpstreamDesktopSettingsModal(
            code,
            selfhostServerSetting,
            selfhostMigrationSetting,
            selfhostMeshSetting
          ),
          map: null,
        };
      }
      if (cleanId === upstreamAddLocalProjectDialog) {
        return {
          code: transformUpstreamAddLocalProjectDialog(code, selfhostNativeFolderPicker),
          map: null,
        };
      }
      return null;
    },
  };
}

export default defineConfig(() => {
  const outDir = process.env.LODYNEST_WEB_OUT_DIR
    ? resolve(process.env.LODYNEST_WEB_OUT_DIR)
    : resolve(webDir, 'dist');

  const stylexConfig = {
    ...componentsStylexOptions,
    unstable_moduleResolution: {
      ...componentsStylexOptions.unstable_moduleResolution,
      rootDir: lodyRoot,
    },
  };

  return {
    root: webDir,
    // Absolute base ensures deep SPA routes resolve `/emojibase/*` and `/assets/*` cleanly.
    base: '/',
    define: {
      __APP_VERSION__: JSON.stringify(process.env.LODYNEST_APP_VERSION || getAppVersion()),
      __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
      __GIT_COMMIT__: JSON.stringify(getGitCommitHash(lodyNestRoot)),
      __OSS_GIT_COMMIT__: JSON.stringify(getGitCommitHash(lodyRoot)),
      'import.meta.env.VITE_LODY_PLATFORM': JSON.stringify('cloud'),
    },
    resolve: {
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'convex'],
      alias: [
        ...loroCrdtBundlerAlias(),
        ...rendererBundleAliases(),
        // Direct source aliases for `@lody/client-e2ee` (not listed in `packages/components` deps)
        {
          find: /^@lody\/client-e2ee\/recovery-workspaces$/,
          replacement: resolve(clientE2eeDir, 'src/recovery-workspaces.ts'),
        },
        {
          find: /^@lody\/client-e2ee\/recovery-port$/,
          replacement: resolve(clientE2eeDir, 'src/recovery-port.ts'),
        },
        {
          find: /^@lody\/client-e2ee\/recovery$/,
          replacement: resolve(clientE2eeDir, 'src/recovery.ts'),
        },
        {
          find: /^@lody\/client-e2ee\/network$/,
          replacement: resolve(clientE2eeDir, 'src/network.ts'),
        },
        {
          find: /^@lody\/client-e2ee$/,
          replacement: resolve(clientE2eeDir, 'src/index.ts'),
        },
        // Zero-fork native UI fusion:
        // 1. Replace OAuth-first login page with native @lody/ui StyleX email/password + invite page
        // 2. Append LodyNest Server/Local-Mode CompactSection inside existing Settings -> About
        {
          find: /^@\/components\/login-page$/,
          replacement: resolve(webDir, 'src/selfhost-login-page.tsx'),
        },
        {
          find: /^@\/components\/settings\/about-setting$/,
          replacement: resolve(webDir, 'src/selfhost-about-setting.tsx'),
        },
        {
          find: /^@\/components\/settings\/settings-tabs$/,
          replacement: resolve(webDir, 'src/selfhost-settings-tabs.tsx'),
        },
        {
          find: /^@\/components\/settings\/settings-code$/,
          replacement: resolve(webDir, 'src/selfhost-settings-code.ts'),
        },
        {
          find: /^@\/components\/settings\/desktop-settings-modal$/,
          replacement: resolve(webDir, 'src/selfhost-desktop-settings-modal.tsx'),
        },
        {
          find: /^@\/components\/chat\/machine-pairing-dialog$/,
          replacement: resolve(webDir, 'src/selfhost-machine-pairing-dialog.tsx'),
        },
        {
          find: /^@\/lib\/daemon-installation$/,
          replacement: resolve(webDir, 'src/selfhost-daemon-installation.ts'),
        },
        {
          find: '@lody-upstream',
          replacement: resolve(componentsDir, 'src'),
        },
        {
          find: '@lody/components',
          replacement: resolve(componentsDir, 'src'),
        },
        {
          find: '@/',
          replacement: `${resolve(componentsDir, 'src')}/`,
        },
      ],
    },
    worker: {
      format: 'es',
      plugins: () => [preservePdfWorkerExports(), loroCrdtWasmUrlWorkaround(), wasm()],
    },
    optimizeDeps: {
      exclude: ['@loro-dev/streams-crdt', '@loro-dev/streams-crdt/zstd'],
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      fs: {
        allow: [searchForWorkspaceRoot(webDir), lodyNestRoot, lodyRoot],
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      minify: true,
      cssMinify: true,
      sourcemap: false,
      rollupOptions: {
        input: {
          index: resolve(webDir, 'index.html'),
        },
        output: {
          onlyExplicitManualChunks: true,
          manualChunks(id) {
            if (id.replaceAll('\\', '/').includes('/node_modules/decimal.js-light/')) {
              return 'decimal';
            }
            if (isMermaidRuntimeDependency(id)) {
              return 'mermaid-deps';
            }
            return undefined;
          },
        },
      },
    },
    plugins: [
      lodynestNativeFusionPlugin(),
      // Rewrites import.meta.env.VITE_* to globalThis.__LODY_RUNTIME_ENV__ BEFORE bundling
      lodyRuntimeEnvShimPlugin(),
      stylex.vite(stylexConfig),
      loroCrdtWasmUrlWorkaround(),
      react(),
      wasm(),
      emojibaseAssetsPlugin(),
      mermaidLazyBoundaryGuardPlugin(),
      bootShellPlugin(),
    ],
  };
});
