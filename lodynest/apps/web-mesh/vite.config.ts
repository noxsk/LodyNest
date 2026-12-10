import fs from 'node:fs';
import path, { resolve } from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import stylex from '@stylexjs/unplugin';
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
import { preservePdfWorkerExports } from '../../../packages/components/vite-pdf-worker';
import { transformUpstreamDesktopSettingsModal } from '../web/src/selfhost-settings-tabs-policy.ts';
import {
  transformUpstreamCreateWorkspaceRuntimeForWebMesh,
  transformUpstreamMachineRpcFacadeForWebMesh,
} from './src/web-mesh-runtime-policy.ts';

const webMeshDir = path.dirname(fileURLToPath(import.meta.url));
const lodyNestRoot = resolve(webMeshDir, '../..');
const webDir = resolve(lodyNestRoot, 'apps/web');
const desktopDir = resolve(lodyNestRoot, 'apps/desktop');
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
    const manifest = JSON.parse(fs.readFileSync(resolve(lodyNestRoot, 'package.json'), 'utf8')) as {
      version?: string;
    };
    return manifest.version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

/**
 * Zero-upstream-edit fusion plugin for LodyNest Web (8787 Mesh Native Web).
 *
 * Compiles upstream `Lody/packages/components` directly in `VITE_LODY_PLATFORM='local'`
 * mode while replacing ONLY the 4 narrow runtime seams (PlatformProvider, Loro Data Plane
 * connection, Local CLI Probe, and virtual Electron IPC client) plus 2 contract-guarded
 * transforms for Data Plane / Session Control / Machine RPC routing.
 */
function lodynestWebMeshFusionPlugin(): Plugin {
  const upstreamAbout = resolve(componentsDir, 'src/components/settings/about-setting.tsx');
  const upstreamSettingsTabs = resolve(componentsDir, 'src/components/settings/settings-tabs.tsx');
  const upstreamSettingsCode = resolve(componentsDir, 'src/components/settings/settings-code.ts');
  const upstreamDesktopSettingsModal = resolve(
    componentsDir,
    'src/components/settings/desktop-settings-modal.tsx'
  );
  const upstreamMachinePairingDialog = resolve(
    componentsDir,
    'src/components/chat/machine-pairing-dialog.tsx'
  );
  const upstreamDaemonInstallation = resolve(componentsDir, 'src/lib/daemon-installation.ts');
  const upstreamLoroSidebar = resolve(componentsDir, 'src/components/loro-sidebar.tsx');
  const upstreamOnboardingOverlay = resolve(
    componentsDir,
    'src/components/onboarding/onboarding-overlay.tsx'
  );

  // 4 narrow Web Mesh runtime seams
  const upstreamLocalPlatformProvider = resolve(
    componentsDir,
    'src/providers/local-platform-provider.ts'
  );
  const upstreamLocalDataPlaneConn = resolve(
    componentsDir,
    'src/providers/local-loro-data-plane-connection.ts'
  );
  const upstreamLocalProbe = resolve(componentsDir, 'src/atoms/local-probe.ts');
  const upstreamElectronIpcClient = resolve(componentsDir, 'src/lib/electron-ipc-client.ts');

  // 2 contract-guarded runtime transforms
  const upstreamCreateWorkspaceRuntime = resolve(
    componentsDir,
    'src/providers/create-workspace-runtime.ts'
  );
  const upstreamMachineRpcFacade = resolve(
    componentsDir,
    'src/providers/workspace-machine-rpc-facade.ts'
  );

  const selfhostAbout = resolve(webDir, 'src/selfhost-about-setting.tsx');
  const selfhostSettingsTabs = resolve(webDir, 'src/selfhost-settings-tabs.tsx');
  const selfhostSettingsCode = resolve(webDir, 'src/selfhost-settings-code.ts');
  const selfhostDesktopSettingsModal = resolve(webDir, 'src/selfhost-desktop-settings-modal.tsx');
  const selfhostMeshSetting = resolve(webDir, 'src/selfhost-mesh-setting.tsx');
  const selfhostMigrationSetting = resolve(webDir, 'src/selfhost-migration-setting.tsx');
  const selfhostMachinePairingDialog = resolve(webDir, 'src/selfhost-machine-pairing-dialog.tsx');
  const selfhostDaemonInstallation = resolve(webDir, 'src/selfhost-daemon-installation.ts');
  const localSidebarBrand = resolve(desktopDir, 'src/local-sidebar-brand.tsx');
  const localOnboardingOverlay = resolve(desktopDir, 'src/local-onboarding-overlay.tsx');

  const webMeshPlatform = resolve(webMeshDir, 'src/mesh-web-platform-provider.ts');
  const webMeshDataPlane = resolve(webMeshDir, 'src/mesh-web-data-plane-connection.ts');
  const webMeshProbe = resolve(webMeshDir, 'src/mesh-web-probe.ts');
  const webMeshIpcClient = resolve(webMeshDir, 'src/mesh-web-ipc-client.ts');

  const upstreamToWrapper = new Map<string, string>([
    [upstreamLocalPlatformProvider, webMeshPlatform],
    [upstreamLocalDataPlaneConn, webMeshDataPlane],
    [upstreamLocalProbe, webMeshProbe],
    [upstreamElectronIpcClient, webMeshIpcClient],
    [upstreamAbout, selfhostAbout],
    [upstreamSettingsTabs, selfhostSettingsTabs],
    [upstreamSettingsCode, selfhostSettingsCode],
    [upstreamDesktopSettingsModal, selfhostDesktopSettingsModal],
    [upstreamMachinePairingDialog, selfhostMachinePairingDialog],
    [upstreamDaemonInstallation, selfhostDaemonInstallation],
    [upstreamLoroSidebar, localSidebarBrand],
    [upstreamOnboardingOverlay, localOnboardingOverlay],
  ]);

  // Core runtime seams must NEVER leak their upstream implementations into web-mesh,
  // even when imported via `@lody-upstream/` from shared desktop wrappers (e.g. local-onboarding-overlay).
  const strictRuntimeSeams = new Map<string, string>([
    [upstreamLocalPlatformProvider, webMeshPlatform],
    [upstreamLocalDataPlaneConn, webMeshDataPlane],
    [upstreamLocalProbe, webMeshProbe],
    [upstreamElectronIpcClient, webMeshIpcClient],
  ]);

  return {
    name: 'lodynest-web-mesh-fusion',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null;
      const cleanImporter = path.resolve(importer.split('?')[0]!);

      // Explicitly resolve `@lody-upstream/` only when targeting a non-runtime wrapper's own base file.
      if (source.startsWith('@lody-upstream/')) {
        const resolvedUpstream = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolvedUpstream) return null;
        const rawUpstreamId = resolvedUpstream.id.split('?')[0] ?? '';
        if (!rawUpstreamId || rawUpstreamId.startsWith('\0')) return null;
        const cleanUpstreamId = path.resolve(rawUpstreamId);
        const strictRedirect = strictRuntimeSeams.get(cleanUpstreamId);
        if (strictRedirect && strictRedirect !== cleanImporter) {
          return strictRedirect;
        }
        return null;
      }

      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const rawCleanId = resolved.id.split('?')[0] ?? '';
      if (!rawCleanId || rawCleanId.startsWith('\0')) return null;
      const cleanId = path.resolve(rawCleanId);

      const redirect = upstreamToWrapper.get(cleanId);
      if (redirect && redirect !== cleanImporter) {
        return redirect;
      }
      return null;
    },
    transform(code, id) {
      const cleanId = path.resolve(id.split('?')[0]!);
      if (cleanId === upstreamCreateWorkspaceRuntime) {
        return {
          code: transformUpstreamCreateWorkspaceRuntimeForWebMesh(code),
          map: null,
        };
      }
      if (cleanId === upstreamMachineRpcFacade) {
        return {
          code: transformUpstreamMachineRpcFacadeForWebMesh(code),
          map: null,
        };
      }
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
      return null;
    },
  };
}

export default defineConfig(() => {
  const outDir = process.env.LODYNEST_WEB_MESH_OUT_DIR
    ? resolve(process.env.LODYNEST_WEB_MESH_OUT_DIR)
    : resolve(webMeshDir, 'dist');

  const stylexConfig = {
    ...componentsStylexOptions,
    unstable_moduleResolution: {
      ...componentsStylexOptions.unstable_moduleResolution,
      rootDir: lodyRoot,
    },
  };

  return {
    root: webMeshDir,
    base: '/',
    define: {
      __APP_VERSION__: JSON.stringify(process.env.LODYNEST_APP_VERSION || getAppVersion()),
      __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
      __GIT_COMMIT__: JSON.stringify(getGitCommitHash(lodyNestRoot)),
      __OSS_GIT_COMMIT__: JSON.stringify(getGitCommitHash(lodyRoot)),
      'import.meta.env.VITE_LODY_PLATFORM': JSON.stringify('local'),
      'import.meta.env.VITE_CONVEX_URL': JSON.stringify(''),
      'import.meta.env.VITE_CONVEX_SITE_URL': JSON.stringify(''),
      'import.meta.env.VITE_LORO_STREAMS_BASE_URL': JSON.stringify(''),
      'import.meta.env.VITE_LORO_STREAMS_WS_URL': JSON.stringify(''),
      'import.meta.env.VITE_POSTHOG_KEY': JSON.stringify(''),
      'import.meta.env.VITE_ONESIGNAL_APP_ID': JSON.stringify(''),
    },
    resolve: {
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
      alias: [
        ...loroCrdtBundlerAlias(),
        ...rendererBundleAliases(),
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
      port: 5174,
      fs: {
        allow: [searchForWorkspaceRoot(webMeshDir), lodyNestRoot, lodyRoot],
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
          index: resolve(webMeshDir, 'index.html'),
        },
        output: {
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
      lodynestWebMeshFusionPlugin(),
      stylex.vite(stylexConfig),
      loroCrdtWasmUrlWorkaround(),
      react(),
      wasm(),
      emojibaseAssetsPlugin(),
      mermaidLazyBoundaryGuardPlugin(),
    ],
  };
});
