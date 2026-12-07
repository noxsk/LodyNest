/**
 * Zero-upstream-edit `electron-vite` configuration that compiles upstream Lody's
 * full OSS Local Mode runtime (`main`, `preload`, `renderer`) for LodyNest's
 * unified dual-mode Desktop app.
 *
 * Output is written strictly to `LODYNEST_LOCAL_OUT_DIR` (never into upstream
 * `Lody/apps/electron/out`), while fusing:
 * - `desktop-bootstrap.ts` -> `local-bootstrap-shim.ts` (preserves `LodyNest` app name)
 * - `menu.ts` -> `local-menu-wrapper.ts` (injects native `Server` switcher submenu)
 * - `preload` -> `local-preload.ts` (adds `window.__LODYNEST_DESKTOP__` alongside `window.ipc`)
 * - `about-setting.tsx` -> `selfhost-about-setting.tsx` (adds native `Settings -> About -> Server`)
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path, { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import stylex from '@stylexjs/unplugin';
import type { Plugin } from 'vite';
import {
  loroCrdtBundlerAlias,
  loroCrdtWasmUrlWorkaround,
} from '../../../packages/components/vite-wasm-workarounds';
import { mermaidLazyBoundaryGuardPlugin } from '../../../packages/components/vite-mermaid-lazy-boundary-guard';
import {
  isMermaidRuntimeDependency,
  rendererBundleAliases,
} from '../../../packages/components/vite-renderer-bundle-aliases';
import { componentsStylexOptions } from '../../../packages/components/stylex-options';
import { emojibaseAssetsPlugin } from '../../../packages/components/vite-emojibase-assets';
import { bootShellPlugin } from '../../../packages/components/vite-boot-shell';
import { preservePdfWorkerExports } from '../../../packages/components/vite-pdf-worker';
import { transformUpstreamDesktopSettingsModal } from '../web/src/selfhost-settings-tabs-policy.ts';
import { transformUpstreamAddLocalProjectDialog } from '../web/src/selfhost-native-folder-picker-policy.ts';
import { transformUpstreamTodayCompanion } from './src/local-today-companion-policy.ts';
import { transformUpstreamCliService } from './src/local-file-preview-policy.ts';

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const lodyNestRoot = resolve(desktopDir, '../..');
const webDir = resolve(lodyNestRoot, 'apps/web');
const parentRepoRoot = resolve(lodyNestRoot, '..');
const lodyRoot = process.env.LODY_UPSTREAM_DIR
  ? resolve(process.env.LODY_UPSTREAM_DIR)
  : fs.existsSync(resolve(parentRepoRoot, 'apps/electron'))
    ? parentRepoRoot
    : resolve(lodyNestRoot, '../Lody');
const electronDir = resolve(lodyRoot, 'apps/electron');
const componentsDir = resolve(lodyRoot, 'packages/components');

const LAZY_OR_NATIVE_MAIN_EXTERNALS = new Set([
  '@devframes/hub-ui',
  '@devframes/json-render-ui',
  '@devframes/plugin-a11y',
  '@devframes/plugin-inspect',
  '@devframes/plugin-terminals',
]);

function readElectronDepNames(): string[] {
  const pkg = JSON.parse(fs.readFileSync(resolve(electronDir, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  return Object.keys(pkg.dependencies ?? {});
}

function getGitCommitHash(dir: string): string {
  try {
    return execSync('git rev-parse HEAD', { cwd: dir }).toString().trim().slice(0, 8);
  } catch {
    return 'unknown';
  }
}

function getAppVersion(): string {
  if (process.env.LODYNEST_APP_VERSION?.trim()) {
    return process.env.LODYNEST_APP_VERSION.trim();
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(resolve(lodyNestRoot, 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function splitIdQuery(id: string): { cleanId: string; query: string } {
  const qIndex = id.indexOf('?');
  if (qIndex < 0) return { cleanId: id, query: '' };
  return { cleanId: id.slice(0, qIndex), query: id.slice(qIndex) };
}

function lodynestLocalMainFusionPlugin(): Plugin {
  const upstreamBootstrap = resolve(electronDir, 'src/main/desktop-bootstrap.ts');
  const upstreamMenu = resolve(electronDir, 'src/main/menu.ts');
  const upstreamSystemProxy = resolve(electronDir, 'src/main/services/system-proxy-env.ts');
  const upstreamLocalFilePreview = resolve(electronDir, 'src/main/services/local-file-preview.ts');
  const upstreamCliService = resolve(electronDir, 'src/main/services/cli-service.ts');
  const upstreamHostLease = resolve(lodyRoot, 'packages/shared/src/node/local-cli-host-lease.ts');
  const upstreamResourcesIcon = resolve(electronDir, 'resources/icon.png');
  const upstreamMacPaddedIcon = resolve(electronDir, 'build/icon-mac.padded.png');
  const shimBootstrap = resolve(desktopDir, 'src/local-bootstrap-shim.ts');
  const shimMenu = resolve(desktopDir, 'src/local-menu-wrapper.ts');
  const shimSystemProxy = resolve(desktopDir, 'src/local-system-proxy-shim.ts');
  const shimLocalFilePreview = resolve(desktopDir, 'src/local-file-preview-shim.ts');
  const localFilePreviewPolicy = resolve(desktopDir, 'src/local-file-preview-policy.ts');
  const shimHostLease = resolve(desktopDir, 'src/local-host-lease-shim.ts');
  const lodynestIcon = resolve(lodyNestRoot, 'assets/icons/icon.png');
  const lodynestMacPaddedIcon = resolve(lodyNestRoot, 'assets/icons/icon-mac.padded.png');

  return {
    name: 'lodynest-local-main-fusion',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null;
      if (
        source.startsWith('@lody-electron-upstream/') ||
        source.startsWith('@lody-shared-upstream/')
      ) {
        return null;
      }
      const cleanImporter = path.resolve(importer.split('?')[0]!);
      if (
        cleanImporter === shimBootstrap ||
        cleanImporter === shimMenu ||
        cleanImporter === shimSystemProxy ||
        cleanImporter === shimLocalFilePreview ||
        cleanImporter === shimHostLease
      ) {
        return null;
      }

      if (source.startsWith('.')) {
        const { cleanId: relSource, query } = splitIdQuery(source);
        const absCandidate = path.resolve(path.dirname(cleanImporter), relSource);
        if (absCandidate === upstreamResourcesIcon && fs.existsSync(lodynestIcon)) {
          return `${lodynestIcon}${query}`;
        }
        if (absCandidate === upstreamMacPaddedIcon && fs.existsSync(lodynestMacPaddedIcon)) {
          return `${lodynestMacPaddedIcon}${query}`;
        }
      }

      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const { cleanId: rawCleanId, query } = splitIdQuery(resolved.id);
      if (rawCleanId.startsWith('\0')) return null;
      const cleanId = path.resolve(rawCleanId);
      if (cleanId === upstreamBootstrap) return shimBootstrap;
      if (cleanId === upstreamMenu) return shimMenu;
      if (cleanId === upstreamSystemProxy) return shimSystemProxy;
      if (cleanId === upstreamLocalFilePreview) return shimLocalFilePreview;
      if (cleanId === upstreamHostLease) return shimHostLease;
      if (cleanId === upstreamResourcesIcon && fs.existsSync(lodynestIcon)) {
        return `${lodynestIcon}${query}`;
      }
      if (cleanId === upstreamMacPaddedIcon && fs.existsSync(lodynestMacPaddedIcon)) {
        return `${lodynestMacPaddedIcon}${query}`;
      }
      return null;
    },
    transform(code, id) {
      const cleanId = path.resolve(id.split('?')[0]!);
      if (cleanId === upstreamCliService) {
        return {
          code: transformUpstreamCliService(code, localFilePreviewPolicy),
          map: null,
        };
      }
      return null;
    },
  };
}

function lodynestLocalRendererFusionPlugin(): Plugin {
  const upstreamAbout = resolve(componentsDir, 'src/components/settings/about-setting.tsx');
  const selfhostAbout = resolve(webDir, 'src/selfhost-about-setting.tsx');
  const upstreamSettingsTabs = resolve(componentsDir, 'src/components/settings/settings-tabs.tsx');
  const selfhostSettingsTabs = resolve(webDir, 'src/selfhost-settings-tabs.tsx');
  const upstreamSettingsCode = resolve(componentsDir, 'src/components/settings/settings-code.ts');
  const selfhostSettingsCode = resolve(webDir, 'src/selfhost-settings-code.ts');
  const upstreamDesktopSettingsModal = resolve(
    componentsDir,
    'src/components/settings/desktop-settings-modal.tsx'
  );
  const selfhostDesktopSettingsModal = resolve(webDir, 'src/selfhost-desktop-settings-modal.tsx');
  const selfhostMeshSetting = resolve(webDir, 'src/selfhost-mesh-setting.tsx');
  const selfhostMigrationSetting = resolve(webDir, 'src/selfhost-migration-setting.tsx');
  const upstreamLocalPlatformProvider = resolve(
    componentsDir,
    'src/providers/local-platform-provider.ts'
  );
  const localPlatformMeshShim = resolve(desktopDir, 'src/local-platform-mesh-shim.ts');
  const upstreamElectronIpcClient = resolve(componentsDir, 'src/lib/electron-ipc-client.ts');
  const localMeshIpcRouter = resolve(desktopDir, 'src/local-mesh-ipc-router.ts');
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
  const upstreamOnboardingOverlay = resolve(
    componentsDir,
    'src/components/onboarding/onboarding-overlay.tsx'
  );
  const localOnboardingOverlay = resolve(desktopDir, 'src/local-onboarding-overlay.tsx');
  const upstreamLoroSidebar = resolve(componentsDir, 'src/components/loro-sidebar.tsx');
  const localSidebarBrand = resolve(desktopDir, 'src/local-sidebar-brand.tsx');
  const upstreamTodayCompanion = resolve(componentsDir, 'src/components/today/today-companion.tsx');
  const localTodayCompanionStyles = resolve(desktopDir, 'src/local-today-companion-styles.ts');
  const upstreamMacPaddedIcon = resolve(electronDir, 'build/icon-mac.padded.png');
  const lodynestMacPaddedIcon = resolve(lodyNestRoot, 'assets/icons/icon-mac.padded.png');

  const wrapperFiles = new Set([
    selfhostAbout,
    selfhostSettingsTabs,
    selfhostSettingsCode,
    selfhostDesktopSettingsModal,
    selfhostMeshSetting,
    selfhostMigrationSetting,
    localPlatformMeshShim,
    localMeshIpcRouter,
    selfhostNativeFolderPicker,
    selfhostMachinePairingDialog,
    selfhostDaemonInstallation,
    localOnboardingOverlay,
    localSidebarBrand,
  ]);

  return {
    name: 'lodynest-local-renderer-fusion',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null;
      if (source.startsWith('@lody-upstream/')) return null;
      const cleanImporter = path.resolve(importer.split('?')[0]!);
      if (wrapperFiles.has(cleanImporter)) {
        return null;
      }

      if (source.startsWith('.')) {
        const { cleanId: relSource, query } = splitIdQuery(source);
        const absCandidate = path.resolve(path.dirname(cleanImporter), relSource);
        if (absCandidate === upstreamMacPaddedIcon && fs.existsSync(lodynestMacPaddedIcon)) {
          return `${lodynestMacPaddedIcon}${query}`;
        }
      }

      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const { cleanId: rawCleanId, query } = splitIdQuery(resolved.id);
      if (rawCleanId.startsWith('\0')) return null;
      const cleanId = path.resolve(rawCleanId);
      if (cleanId === upstreamAbout) return selfhostAbout;
      if (cleanId === upstreamSettingsTabs) return selfhostSettingsTabs;
      if (cleanId === upstreamSettingsCode) return selfhostSettingsCode;
      if (cleanId === upstreamDesktopSettingsModal) return selfhostDesktopSettingsModal;
      if (cleanId === upstreamMachinePairingDialog) return selfhostMachinePairingDialog;
      if (cleanId === upstreamDaemonInstallation) return selfhostDaemonInstallation;
      if (cleanId === upstreamOnboardingOverlay) return localOnboardingOverlay;
      if (cleanId === upstreamLoroSidebar) return localSidebarBrand;
      if (cleanId === upstreamLocalPlatformProvider) return localPlatformMeshShim;
      if (cleanId === upstreamElectronIpcClient) return localMeshIpcRouter;
      if (cleanId === upstreamMacPaddedIcon && fs.existsSync(lodynestMacPaddedIcon)) {
        return `${lodynestMacPaddedIcon}${query}`;
      }
      return null;
    },
    transform(code, id) {
      const cleanId = path.resolve(id.split('?')[0]!);
      if (cleanId === upstreamDesktopSettingsModal) {
        return {
          code: transformUpstreamDesktopSettingsModal(
            code,
            selfhostMeshSetting,
            selfhostMigrationSetting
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
      if (cleanId === upstreamTodayCompanion) {
        return {
          code: transformUpstreamTodayCompanion(code, localTodayCompanionStyles),
          map: null,
        };
      }
      return null;
    },
  };
}

export default defineConfig(() => {
  const localOutDir = process.env.LODYNEST_LOCAL_OUT_DIR
    ? resolve(process.env.LODYNEST_LOCAL_OUT_DIR)
    : resolve(desktopDir, 'dist-local-out');

  const allElectronDeps = readElectronDepNames();
  const mainBundledDeps = allElectronDeps.filter((dep) => !LAZY_OR_NATIVE_MAIN_EXTERNALS.has(dep));

  // Keep local OSS build deterministic: never inherit cloud VITE_* env vars.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('VITE_')) {
      delete process.env[key];
    }
  }
  process.env.VITE_LODY_PLATFORM = 'local';

  const viteEnvDefine = {
    'import.meta.env.VITE_LODY_PLATFORM': JSON.stringify('local'),
  };

  const stylexConfig = {
    ...componentsStylexOptions,
    unstable_moduleResolution: {
      ...componentsStylexOptions.unstable_moduleResolution,
      rootDir: lodyRoot,
    },
  };

  return {
    main: {
      root: electronDir,
      envDir: false,
      envPrefix: '__LodyPublicBuildOnlyPrefix__',
      define: {
        ...viteEnvDefine,
        __LODY_E2E_CLOCK_BUILD__: 'false',
      },
      resolve: {
        alias: [
          {
            find: '@lody-electron-upstream',
            replacement: resolve(electronDir, 'src'),
          },
          {
            find: '@lody-shared-upstream',
            replacement: resolve(lodyRoot, 'packages/shared/src'),
          },
          {
            find: /^@lody\/shared\/node\/local-cli-host-lease$/,
            replacement: resolve(desktopDir, 'src/local-host-lease-shim.ts'),
          },
          {
            find: /^electron-sparkle-updater$/,
            replacement: resolve(desktopDir, 'src/sparkle-stub.ts'),
          },
          {
            find: /^better-sqlite3$/,
            replacement: resolve(desktopDir, 'src/better-sqlite3-loader.ts'),
          },
        ],
      },
      plugins: [lodynestLocalMainFusionPlugin()],
      build: {
        outDir: resolve(localOutDir, 'main'),
        emptyOutDir: true,
        lib: {
          entry: {
            'local-engine': resolve(electronDir, 'src/main/index.ts'),
          },
          formats: ['cjs'],
        },
        rollupOptions: {
          output: {
            entryFileNames: '[name].js',
            // Keep all main chunks directly inside `out/main/` so `__dirname` stays
            // identical for `window.ts` (`../renderer`, `../preload`) and `assert-sender.ts`.
            chunkFileNames: '[name]-[hash].js',
          },
        },
        externalizeDeps: {
          include: [...LAZY_OR_NATIVE_MAIN_EXTERNALS],
          exclude: mainBundledDeps,
        },
      },
    },
    preload: {
      root: electronDir,
      envDir: false,
      envPrefix: '__LodyPublicBuildOnlyPrefix__',
      define: viteEnvDefine,
      build: {
        outDir: resolve(localOutDir, 'preload'),
        emptyOutDir: true,
        lib: {
          entry: {
            index: resolve(desktopDir, 'src/local-preload.ts'),
          },
          formats: ['cjs'],
        },
        rollupOptions: {
          output: {
            entryFileNames: '[name].js',
            chunkFileNames: '[name]-[hash].js',
          },
        },
        externalizeDeps: {
          exclude: allElectronDeps,
        },
      },
    },
    renderer: {
      root: resolve(electronDir, 'src/renderer'),
      envDir: false,
      envPrefix: '__LodyPublicBuildOnlyPrefix__',
      define: {
        ...viteEnvDefine,
        __LODY_ELECTRON_RENDERER__: 'true',
        __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
        __GIT_COMMIT__: JSON.stringify(getGitCommitHash(lodyNestRoot)),
        __OSS_GIT_COMMIT__: JSON.stringify(getGitCommitHash(lodyRoot)),
        __APP_VERSION__: JSON.stringify(getAppVersion()),
      },
      resolve: {
        dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'convex'],
        alias: [
          ...loroCrdtBundlerAlias(),
          ...rendererBundleAliases(),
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
            find: /^@\/components\/onboarding\/onboarding-overlay$/,
            replacement: resolve(desktopDir, 'src/local-onboarding-overlay.tsx'),
          },
          {
            find: /^@\/components\/loro-sidebar$/,
            replacement: resolve(desktopDir, 'src/local-sidebar-brand.tsx'),
          },
          {
            find: /^@\/providers\/local-platform-provider$/,
            replacement: resolve(desktopDir, 'src/local-platform-mesh-shim.ts'),
          },
          {
            find: '@lody-upstream',
            replacement: resolve(componentsDir, 'src'),
          },
          {
            find: '@renderer',
            replacement: resolve(electronDir, 'src/renderer/src'),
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
      build: {
        outDir: resolve(localOutDir, 'renderer'),
        emptyOutDir: true,
        minify: true,
        cssMinify: true,
        sourcemap: false,
        rollupOptions: {
          input: {
            index: resolve(electronDir, 'src/renderer/index.html'),
            devbar: resolve(electronDir, 'src/renderer/devbar.html'),
            prImage: resolve(electronDir, 'src/renderer/pr-image.html'),
            recovery: resolve(electronDir, 'src/renderer/recovery.html'),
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
        lodynestLocalRendererFusionPlugin(),
        stylex.vite(stylexConfig),
        loroCrdtWasmUrlWorkaround(),
        react(),
        wasm(),
        emojibaseAssetsPlugin(),
        mermaidLazyBoundaryGuardPlugin(),
        bootShellPlugin(),
      ],
    },
  };
});
