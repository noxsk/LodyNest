import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, session, shell } from 'electron';
import {
  connectProfileFromBootstrapUri,
  removeProfile,
  setClientMode,
} from '../../../packages/cli/src/profiles.ts';
import {
  getDesktopConnectionStateSnapshot,
  resolveDesktopLaunchContext,
  verifyElectronCertWithPinnedCa,
  type DesktopLaunchContext,
} from './profile-bridge.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_RENDERER_INDEX = path.resolve(__dirname, '../../web/dist/index.html');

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

function createMainWindow(): BrowserWindow {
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

  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    title:
      launchContext.mode === 'cloud' ? `Lody — ${launchContext.profile.name}` : 'Lody',
    webPreferences: {
      preload: path.join(__dirname, 'preload.ts'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const allowedPrefix = launchContext.targetOrigin;
    if (!allowedPrefix || !url.startsWith(allowedPrefix)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  if (launchContext.mode === 'cloud') {
    void win.loadURL(launchContext.targetOrigin);
  } else if (launchContext.targetOrigin) {
    void win.loadURL(launchContext.targetOrigin);
  } else if (fs.existsSync(LOCAL_RENDERER_INDEX)) {
    void win.loadFile(LOCAL_RENDERER_INDEX);
  } else {
    // Graceful minimal fallback only if local renderer dist hasn't been built yet
    void win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        '<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;padding:40px;color:#888;background:#111">' +
          '<p>Local renderer bundle not built yet. Run <code>pnpm --filter @lodynest/web build</code> or connect a server via CLI: <code>lodynest cloud connect &lt;uri&gt;</code>.</p></body></html>'
      )}`
    );
  }

  mainWindow = win;
  return win;
}

void app.whenReady().then(() => {
  registerIpcHandlers();
  installNativeMenu();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
