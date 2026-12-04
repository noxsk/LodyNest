import fs from 'node:fs';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import stylex from '@stylexjs/unplugin';
import { lodyRuntimeEnvShimPlugin } from '../../packages/runtime-env-shim/src/index.ts';

const webDir = __dirname;
const lodyNestRoot = resolve(webDir, '../..');
const parentRepoRoot = resolve(lodyNestRoot, '..');
const lodyRoot = process.env.LODY_UPSTREAM_DIR
  ? resolve(process.env.LODY_UPSTREAM_DIR)
  : fs.existsSync(resolve(parentRepoRoot, 'packages/components'))
    ? parentRepoRoot
    : resolve(lodyNestRoot, '../Lody');
const componentsDir = resolve(lodyRoot, 'packages/components');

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

export default defineConfig(async () => {
  // Dynamically import upstream Vite helpers directly from read-only `../Lody`
  const [
    { componentsStylexOptions },
    { loroCrdtBundlerAlias, loroCrdtWasmUrlWorkaround },
    { isMermaidRuntimeDependency, rendererBundleAliases },
    { emojibaseAssetsPlugin },
    { mermaidLazyBoundaryGuardPlugin },
    { bootShellPlugin },
    { preservePdfWorkerExports },
  ] = await Promise.all([
    import(resolve(componentsDir, 'stylex-options.ts')),
    import(resolve(componentsDir, 'vite-wasm-workarounds.ts')),
    import(resolve(componentsDir, 'vite-renderer-bundle-aliases.ts')),
    import(resolve(componentsDir, 'vite-emojibase-assets.ts')),
    import(resolve(componentsDir, 'vite-mermaid-lazy-boundary-guard.ts')),
    import(resolve(componentsDir, 'vite-boot-shell.ts')),
    import(resolve(componentsDir, 'vite-pdf-worker.ts')),
  ]);

  return {
    root: webDir,
    // Absolute base ensures deep SPA routes resolve `/emojibase/*` and `/assets/*` cleanly.
    base: '/',
    define: {
      __APP_VERSION__: JSON.stringify(getAppVersion()),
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
      outDir: resolve(webDir, 'dist'),
      emptyOutDir: true,
      minify: 'esbuild',
      cssMinify: true,
      sourcemap: false,
      rollupOptions: {
        input: {
          index: resolve(webDir, 'index.html'),
        },
        output: {
          onlyExplicitManualChunks: true,
          manualChunks(id) {
            if (isMermaidRuntimeDependency(id)) {
              return 'mermaid-deps';
            }
            return undefined;
          },
        },
      },
    },
    plugins: [
      // Rewrites import.meta.env.VITE_* to globalThis.__LODY_RUNTIME_ENV__ BEFORE bundling
      lodyRuntimeEnvShimPlugin(),
      stylex.vite(componentsStylexOptions),
      loroCrdtWasmUrlWorkaround(),
      react(),
      wasm(),
      emojibaseAssetsPlugin(),
      mermaidLazyBoundaryGuardPlugin(),
      bootShellPlugin(),
    ],
  };
});
