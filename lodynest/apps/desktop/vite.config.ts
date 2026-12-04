import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { lodyRuntimeEnvShimPlugin } from '../../packages/runtime-env-shim/src/index.ts';

const desktopDir = __dirname;
const webSrcDir = resolve(desktopDir, '../web/src');

export default defineConfig({
  plugins: [lodyRuntimeEnvShimPlugin()],
  resolve: {
    alias: [
      // Share the exact same zero-fork native UI fusion components in both Web and Desktop shells
      {
        find: /^@\/components\/login-page$/,
        replacement: resolve(webSrcDir, 'selfhost-login-page.tsx'),
      },
      {
        find: /^@\/components\/settings\/about-setting$/,
        replacement: resolve(webSrcDir, 'selfhost-about-setting.tsx'),
      },
    ],
  },
});
