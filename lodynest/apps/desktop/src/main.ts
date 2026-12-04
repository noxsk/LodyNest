import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, session, shell } from 'electron';
import {
  connectProfileFromBootstrapUri,
  removeProfile,
  setClientMode,
} from '../../../packages/cli/src/profiles.ts';
import { renderRuntimeEnvScript } from '../../../packages/runtime-env-shim/src/index.ts';
import {
  getDesktopConnectionStateSnapshot,
  resolveDesktopLaunchContext,
  verifyElectronCertWithPinnedCa,
  type DesktopLaunchContext,
} from './profile-bridge.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function resolvePreloadScript(): string {
  const candidates = [
    path.join(__dirname, 'preload.cjs'),
    path.join(__dirname, 'preload.js'),
    path.join(__dirname, 'preload.ts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

function resolveLocalWebDistDir(): string | undefined {
  const resourcesPath =
    typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0
      ? process.resourcesPath
      : undefined;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'web-dist') : undefined,
    path.resolve(__dirname, 'web-dist'),
    path.resolve(__dirname, '../web-dist'),
    path.resolve(__dirname, '../../../web-dist'),
    path.resolve(__dirname, '../../web/dist'),
  ].filter((dir): dir is string => Boolean(dir));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return undefined;
}

/**
 * Serves the bundled Web SPA over an ephemeral loopback origin (`http://127.0.0.1:<port>`)
 * in serverless Local mode so `/runtime-env.js`, `/assets/*`, `/emojibase/*`, and
 * SPA deep routes (`/local/settings/about`) work identically to HTTPS Cloud mode.
 */
async function startLocalRendererServer(
  webDistDir: string
): Promise<{ origin: string; close: () => Promise<void> }> {
  const resolvedRoot = path.resolve(webDistDir);
  const indexHtmlPath = path.join(resolvedRoot, 'index.html');
  let boundOrigin = 'http://127.0.0.1';

  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] || '/');
    if (urlPath === '/runtime-env.js') {
      const script = renderRuntimeEnvScript({
        VITE_LODY_PLATFORM: 'local',
        VITE_SITE_URL: boundOrigin,
        VITE_SERVER_URL: boundOrigin,
        VITE_CONVEX_DEPLOY_URL: boundOrigin,
        VITE_CONVEX_SITE_URL: boundOrigin,
        VITE_SESSION_SHARE_ORIGIN: boundOrigin,
        VITE_LODY_ENV: 'local',
        VITE_LORO_STREAMS_WS_ENABLED: '0',
      });
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(script);
      return;
    }

    const relativePath = urlPath.replace(/^\/+/, '');
    const candidatePath = path.resolve(resolvedRoot, relativePath);
    const isInsideRoot =
      candidatePath === resolvedRoot || candidatePath.startsWith(`${resolvedRoot}${path.sep}`);

    if (isInsideRoot && relativePath.length > 0 && fs.existsSync(candidatePath)) {
      const stat = fs.statSync(candidatePath);
      if (stat.isFile()) {
        const ext = path.extname(candidatePath).toLowerCase();
        res.writeHead(200, {
          'content-type': STATIC_MIME_TYPES[ext] ?? 'application/octet-stream',
          'cache-control': relativePath.startsWith('assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        });
        fs.createReadStream(candidatePath).pipe(res);
        return;
      }
    }

    // SPA fallback for client-side routes (e.g. `/local/settings/about`)
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache',
    });
    fs.createReadStream(indexHtmlPath).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  boundOrigin = `http://127.0.0.1:${port}`;

  return {
    origin: boundOrigin,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function parseCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1]!.startsWith('--')) {
    return process.argv[idx + 1];
  }
  return undefined;
}

const requestedProfileId = parseCliArg('--profile');
const forceLocal = process.argv.includes('--local');
const launchContext: DesktopLaunchContext = resolveDesktopLaunchContext({
  profileId: requestedProfileId,
  forceLocal,
  localRendererUrl: process.env.LODYNEST_LOCAL_RENDERER_URL?.trim(),
});

// Isolate Electron `userData` strictly per operating mode (`local` vs each LodyNest server profile)
// BEFORE `app.whenReady()` so sessions, IndexedDB, and E2EE keys never collide.
fs.mkdirSync(launchContext.electronUserDataDir, { recursive: true });
app.setPath('userData', launchContext.electronUserDataDir);
Object.assign(process.env, launchContext.runtimeEnv);

let mainWindow: BrowserWindow | null = null;
let localRendererServer: { origin: string; close: () => Promise<void> } | null = null;

function relaunchIntoTarget(target: { mode: 'local' } | { mode: 'cloud'; profileId: string }): void {
  const cleanedArgs = process.argv
    .slice(1)
    .filter(
      (arg, i, arr) =>
        arg !== '--local' && arg !== '--profile' && arr[i - 1] !== '--profile'
    );
  const nextArgs =
    target.mode === 'local'
      ? [...cleanedArgs, '--local']
      : [...cleanedArgs, '--profile', target.profileId];
  app.relaunch({ args: nextArgs });
  app.exit(0);
}

function registerIpcHandlers(): void {
  ipcMain.handle('lodynest:get-state', () => getDesktopConnectionStateSnapshot());
  ipcMain.handle(
    'lodynest:connect-bootstrap',
    async (_evt, input: { uri: string; name?: string }) => {
      const profile = await connectProfileFromBootstrapUri({
        bootstrapUri: input.uri,
        name: input.name,
      });
      installNativeMenu();
      return {
        id: profile.id,
        name: profile.name,
        publicOrigin: profile.publicOrigin,
        tailscaleOrigin: profile.tailscaleOrigin,
        caFingerprintHuman: profile.caFingerprintHuman,
        preferTailscale: profile.preferTailscale,
      };
    }
  );
  ipcMain.handle(
    'lodynest:switch-mode',
    (_evt, target: { mode: 'local' } | { mode: 'cloud'; profileId: string }) => {
      if (target.mode === 'local') {
        setClientMode('local');
      } else {
        setClientMode('cloud', { profileId: target.profileId });
      }
      relaunchIntoTarget(target);
    }
  );
  ipcMain.handle('lodynest:remove-profile', (_evt, input: { profileId: string }) => {
    const removed = removeProfile(input.profileId);
    installNativeMenu();
    return { removed };
  });
}

function navigateToNativeServerSettings(): void {
  if (!mainWindow) return;
  // Navigate directly inside Lody's existing Settings -> About view (zero foreign popup windows)
  void mainWindow.webContents.executeJavaScript(`
    (() => {
      const match = window.location.pathname.match(/^\\/([^/]+)/);
      const ws = match && match[1] && match[1] !== 'login' ? match[1] : 'local';
      if (window.location.protocol === 'file:') {
        window.location.hash = '#/' + ws + '/settings/about';
      } else {
        window.history.pushState({}, '', '/' + ws + '/settings/about');
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    })();
  `);
}

function installNativeMenu(): void {
  const snapshot = getDesktopConnectionStateSnapshot();
  const serverSubmenu: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Local (No Server)',
      type: 'radio',
      checked: snapshot.mode === 'local',
      click: () => {
        if (snapshot.mode !== 'local') {
          setClientMode('local');
          relaunchIntoTarget({ mode: 'local' });
        }
      },
    },
    ...(snapshot.profiles.length > 0 ? [{ type: 'separator' as const }] : []),
    ...snapshot.profiles.map((p) => ({
      label: `${p.name} (${new URL(p.publicOrigin).host})`,
      type: 'radio' as const,
      checked: snapshot.mode === 'cloud' && snapshot.activeProfileId === p.id,
      click: () => {
        if (snapshot.mode !== 'cloud' || snapshot.activeProfileId !== p.id) {
          setClientMode('cloud', { profileId: p.id });
          relaunchIntoTarget({ mode: 'cloud', profileId: p.id });
        }
      },
    })),
    { type: 'separator' },
    {
      label: 'Manage Servers in Settings…',
      accelerator: 'CmdOrCtrl+Shift+K',
      click: () => navigateToNativeServerSettings(),
    },
  ];

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Lody',
      submenu: [
        { label: 'Server', submenu: serverSubmenu },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow(): Promise<BrowserWindow> {
  // Enforce SPKI-pinned Private Root CA trust strictly when in Cloud mode
  if (launchContext.mode === 'cloud') {
    session.defaultSession.setCertificateVerifyProc((request, callback) => {
      const decision = verifyElectronCertWithPinnedCa({
        hostname: request.hostname,
        leafCertPem: request.certificate.data,
        profile: launchContext.profile,
        caCertPem: launchContext.caCertPem,
      });
      callback(decision);
    });
  }

  let localOrigin = launchContext.mode === 'local' ? launchContext.targetOrigin : undefined;
  if (launchContext.mode === 'local' && !localOrigin) {
    const webDistDir = resolveLocalWebDistDir();
    if (webDistDir) {
      if (!localRendererServer) {
        localRendererServer = await startLocalRendererServer(webDistDir);
      }
      localOrigin = localRendererServer.origin;
    }
  }

  const allowedOrigin =
    launchContext.mode === 'cloud' ? launchContext.targetOrigin : localOrigin;

  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    title:
      launchContext.mode === 'cloud' ? `Lody — ${launchContext.profile.name}` : 'Lody',
    webPreferences: {
      preload: resolvePreloadScript(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!allowedOrigin || !url.startsWith(allowedOrigin)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  if (launchContext.mode === 'cloud') {
    void win.loadURL(launchContext.targetOrigin);
  } else if (localOrigin) {
    void win.loadURL(localOrigin);
  } else {
    // Graceful minimal fallback only if local renderer dist hasn't been built yet
    void win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        '<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;padding:40px;color:#888;background:#111">' +
          '<p>Local renderer bundle not built yet. Run <code>npm run build:web</code> or connect a server via menu (Lody &rarr; Server) or CLI: <code>lodynest cloud connect &lt;uri&gt;</code>.</p></body></html>'
      )}`
    );
  }

  mainWindow = win;
  return win;
}

void app.whenReady().then(async () => {
  registerIpcHandlers();
  installNativeMenu();
  await createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on('will-quit', () => {
  if (localRendererServer) {
    void localRendererServer.close();
    localRendererServer = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
