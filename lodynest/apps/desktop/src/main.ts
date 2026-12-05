import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, net, session, shell } from 'electron';
import {
  connectProfileFromBootstrapUri,
  LOCAL_HOST_PROFILE_ID,
  removeProfile,
  resolveLodyNestHome,
  setClientMode,
} from '../../../packages/cli/src/profiles.ts';
import {
  applyDataMigration,
  discoverDataInstallations,
  inspectDataDirectory,
  planDataMigration,
  type DataMigrationApplyInput,
  type DataMigrationResult,
} from '../../../packages/cli/src/data-migration.ts';
import {
  isLoopbackUrl,
  startRuntimeArtifactsRelay,
  type RuntimeArtifactsRelayHandle,
} from '../../../packages/cli/src/runtime-relay.ts';
import { setDesktopRuntimeHooks } from './desktop-hooks.ts';
import {
  getDesktopMenuCopy,
  resolveDesktopLocale,
  serializePreferredSystemLanguagesArg,
  type DesktopLocale,
} from './desktop-i18n.ts';
import {
  DesktopEmbeddedHostManager,
  renderLocalHostBootingHtml,
  type DesktopStartHostInput,
} from './embedded-server.ts';
import { startLocalRendererServer } from './local-renderer-server.ts';
import {
  getDesktopConnectionStateSnapshot,
  renderCloudLoadFailureHtml,
  resolveDesktopLaunchContext,
  resolveLocalEngineEntry,
  verifyElectronCertWithPinnedCa,
  type DesktopLaunchContext,
} from './profile-bridge.ts';

const currentDir = typeof __dirname === 'string' ? __dirname : process.cwd();
const nodeRequire =
  typeof require === 'function' ? require : createRequire(path.join(currentDir, 'index.js'));

function resolveCloudPreloadScript(): string {
  const candidates = [
    path.resolve(currentDir, '../preload/cloud.cjs'),
    path.join(currentDir, 'preload.cjs'),
    path.join(currentDir, 'preload.js'),
    path.join(currentDir, 'preload.ts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

function resolveDesktopIconPath(filename: 'icon.png' | 'icon-mac.padded.png'): string | undefined {
  const resourcesPath =
    typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0
      ? process.resourcesPath
      : undefined;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'app.asar.unpacked', 'resources', filename) : undefined,
    resourcesPath ? path.join(resourcesPath, filename) : undefined,
    path.resolve(currentDir, '../../resources', filename),
    path.resolve(currentDir, '../../build', filename),
    path.resolve(currentDir, '../../../assets/icons', filename),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function resolveLocalWebDistDir(): string | undefined {
  const resourcesPath =
    typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0
      ? process.resourcesPath
      : undefined;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'web-dist') : undefined,
    path.resolve(currentDir, 'web-dist'),
    path.resolve(currentDir, '../web-dist'),
    path.resolve(currentDir, '../../web-dist'),
    path.resolve(currentDir, '../../../web-dist'),
    path.resolve(currentDir, '../../web/dist'),
  ].filter((dir): dir is string => Boolean(dir));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return undefined;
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
const forceConnectServer = process.argv.includes('--connect-server');

const launchContext: DesktopLaunchContext = resolveDesktopLaunchContext({
  profileId: requestedProfileId,
  forceLocal,
  localRendererUrl: process.env.LODYNEST_LOCAL_RENDERER_URL?.trim(),
});

const localEngineEntry = resolveLocalEngineEntry([currentDir]);
const localRuntimeAvailable = Boolean(localEngineEntry);
const useLocalEngine =
  launchContext.mode === 'local' && !forceConnectServer && Boolean(localEngineEntry);

// Isolate Electron `userData`, `sessionData`, and `logs` strictly per operating mode
// (`local` vs each LodyNest server profile) BEFORE `app.whenReady()` and BEFORE any
// local-engine store opens so sessions, IndexedDB, logs, and E2EE keys never collide
// with official Lody (`~/.lody`, `~/.lody-oss`, `~/Library/Application Support/Lody*`).
app.setName('LodyNest');
fs.mkdirSync(launchContext.electronUserDataDir, { recursive: true });
const isolatedLogsDir = path.join(path.dirname(launchContext.electronUserDataDir), 'logs');
fs.mkdirSync(isolatedLogsDir, { recursive: true });
app.setPath('userData', launchContext.electronUserDataDir);
app.setPath('sessionData', launchContext.electronUserDataDir);
app.setPath('logs', isolatedLogsDir);
Object.assign(process.env, launchContext.runtimeEnv);

type StoredLastMigrationOutcome =
  | { status: 'ok'; result: DataMigrationResult }
  | { status: 'error'; error: string; finishedAt: string };

function getMigrationStatePaths(): {
  pendingPath: string;
  lastResultPath: string;
} {
  const home = resolveLodyNestHome();
  return {
    pendingPath: path.join(home, 'pending-migration.json'),
    lastResultPath: path.join(home, 'last-migration-result.json'),
  };
}

function writeLastMigrationOutcome(outcome: StoredLastMigrationOutcome): void {
  const { lastResultPath } = getMigrationStatePaths();
  fs.mkdirSync(path.dirname(lastResultPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(lastResultPath, `${JSON.stringify(outcome, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function readLastMigrationOutcome(): StoredLastMigrationOutcome | null {
  const { lastResultPath } = getMigrationStatePaths();
  if (!fs.existsSync(lastResultPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(lastResultPath, 'utf8')) as StoredLastMigrationOutcome;
  } catch {
    return null;
  }
}

function isSameNormalizedDir(a: string, b: string): boolean {
  const normA = fs.existsSync(a) ? fs.realpathSync(a) : path.resolve(a);
  const normB = fs.existsSync(b) ? fs.realpathSync(b) : path.resolve(b);
  return normA === normB;
}

// Execute any queued active-target migration cleanly BEFORE the embedded Local Mode CLI
// opens SQLite, eliminating any possibility of in-memory LoroRepo overwrite conflicts.
(function runPendingMigrationBeforeEngineBoot() {
  const { pendingPath } = getMigrationStatePaths();
  if (!fs.existsSync(pendingPath)) return;
  let pending: DataMigrationApplyInput | null = null;
  try {
    pending = JSON.parse(fs.readFileSync(pendingPath, 'utf8')) as DataMigrationApplyInput;
  } catch (err) {
    writeLastMigrationOutcome({
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      finishedAt: new Date().toISOString(),
    });
  } finally {
    try {
      fs.rmSync(pendingPath, { force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
  if (!pending) return;
  try {
    const result = applyDataMigration({ ...pending, allowLiveTarget: true });
    writeLastMigrationOutcome({ status: 'ok', result });
  } catch (err) {
    writeLastMigrationOutcome({
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      finishedAt: new Date().toISOString(),
    });
  }
})();

let mainWindow: BrowserWindow | null = null;
let connectServerWindow: BrowserWindow | null = null;
let localRendererServer: { origin: string; close: () => Promise<void> } | null = null;
let runtimeArtifactsRelay: RuntimeArtifactsRelayHandle | null = null;
let runtimeArtifactsRelayPromise: Promise<string | null> | null = null;
let pendingRelayUpstreamBaseUrl: string | undefined;
let pendingRelayProxyUrl: string | undefined;
let localEngineMenuRefresher: (() => void) | null = null;
let localEngineOpenAboutSettings: (() => void) | null = null;
let pendingRelaunchArgs: string[] | null = null;
let hostStoppedForQuit = false;
let relaunchInProgress = false;

const isActiveLocalHostProfile =
  launchContext.mode === 'cloud' &&
  (launchContext.profile.id === LOCAL_HOST_PROFILE_ID || launchContext.profile.isLocalHost === true);

const embeddedHost = new DesktopEmbeddedHostManager({
  searchDirs: [currentDir],
  resolveWebDistDir: resolveLocalWebDistDir,
  ensureRuntimeRelayOrigin: ensureRuntimeArtifactsRelay,
  downloadFetchImpl: async (input, init) => {
    if (!app.isReady()) {
      await app.whenReady();
    }
    return net.fetch(input as string, init as RequestInit) as unknown as Response;
  },
  onStateChange: (snapshot) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('lodynest:host:state-changed', snapshot);
      }
    }
    if (app.isReady()) {
      refreshNativeMenus();
    }
  },
  onLog: (level, message) => {
    if (level === 'error') console.error(message);
    else if (level === 'warn') console.warn(message);
    else console.info(message);
  },
});

function ensureRuntimeArtifactsRelay(): Promise<string | null> {
  if (process.env.LODY_RUNTIME_RELAY_DISABLE === '1') {
    return Promise.resolve(null);
  }
  if (runtimeArtifactsRelay) {
    return Promise.resolve(runtimeArtifactsRelay.origin);
  }
  if (runtimeArtifactsRelayPromise) {
    return runtimeArtifactsRelayPromise;
  }

  const configuredEnvBase = process.env.LODY_RUNTIME_BASE_URL?.trim();
  const initialUpstream =
    pendingRelayUpstreamBaseUrl ??
    (configuredEnvBase && !isLoopbackUrl(configuredEnvBase) ? configuredEnvBase : undefined);

  runtimeArtifactsRelayPromise = startRuntimeArtifactsRelay({
    upstreamBaseUrl: initialUpstream,
    primaryFetch: async (url, init) => {
      if (!app.isReady()) {
        await app.whenReady();
      }
      const response = await net.fetch(url, {
        method: init.method,
        headers: init.headers,
        signal: init.signal,
        redirect: init.redirect ?? 'follow',
        cache: 'no-store',
      });
      return {
        status: response.status,
        headers: response.headers,
        body: response.body as ReadableStream<Uint8Array> | null,
        arrayBuffer: () => response.arrayBuffer(),
      };
    },
    onLog: (level, message) => {
      if (level === 'warn') {
        console.warn(message);
      } else {
        console.info(message);
      }
    },
  })
    .then((handle) => {
      runtimeArtifactsRelay = handle;
      if (pendingRelayUpstreamBaseUrl) {
        handle.setUpstreamBaseUrl(pendingRelayUpstreamBaseUrl);
      }
      if (pendingRelayProxyUrl) {
        handle.setFallbackProxyUrl(pendingRelayProxyUrl);
      }
      return handle.origin;
    })
    .catch((error) => {
      runtimeArtifactsRelayPromise = null;
      console.warn('[lodynest] Failed to start runtime artifacts relay:', error);
      return null;
    });

  return runtimeArtifactsRelayPromise;
}

function buildRelaunchArgs(
  target: { mode: 'local' } | { mode: 'cloud'; profileId: string }
): string[] {
  const cleanedArgs = process.argv
    .slice(1)
    .filter(
      (arg, i, arr) =>
        arg !== '--local' &&
        arg !== '--connect-server' &&
        arg !== '--profile' &&
        arr[i - 1] !== '--profile'
    );
  return target.mode === 'local'
    ? [...cleanedArgs, '--local']
    : [...cleanedArgs, '--profile', target.profileId];
}

function relaunchIntoTarget(
  target: { mode: 'local' } | { mode: 'cloud'; profileId: string }
): void {
  // Fast-path: already running full Local Mode (e.g. user clicked "Continue in Local Mode"
  // from the Connect Server modal) -> simply close the modal and focus the workspace.
  if (useLocalEngine && target.mode === 'local') {
    if (connectServerWindow && !connectServerWindow.isDestroyed()) {
      connectServerWindow.close();
    }
    const existing = BrowserWindow.getAllWindows().find(
      (win) => !win.isDestroyed() && win !== connectServerWindow
    );
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
    }
    return;
  }

  if (relaunchInProgress) return;
  relaunchInProgress = true;

  const nextArgs = buildRelaunchArgs(target);
  if (useLocalEngine) {
    // Let `before-quit` cleanly tear down the embedded server (if running) and upstream's
    // local CLI daemon before Electron relaunches into Cloud Mode.
    pendingRelaunchArgs = nextArgs;
    app.quit();
    return;
  }

  void (async () => {
    if (localRendererServer) {
      try {
        await localRendererServer.close();
      } catch {
        // Ignore close errors
      }
      localRendererServer = null;
    }
    // Always release embedded server ports & child processes BEFORE spawning the new instance
    try {
      await embeddedHost.stop({ persistDisabled: false });
    } catch {
      // Ignore teardown errors during relaunch
    }
    app.relaunch({ args: nextArgs });
    app.exit(0);
  })();
}

function getLiveConnectionStateSnapshot() {
  const snapshot = getDesktopConnectionStateSnapshot(undefined, { localRuntimeAvailable });
  if (launchContext.mode === 'local') {
    return {
      ...snapshot,
      mode: 'local' as const,
      activeProfileId: null,
      activeOrigin: null,
      localRuntimeAvailable,
    };
  }
  return {
    ...snapshot,
    mode: 'cloud' as const,
    activeProfileId: launchContext.profile.id,
    activeOrigin: launchContext.targetOrigin,
    localRuntimeAvailable,
  };
}

function refreshNativeMenus(): void {
  if (useLocalEngine) {
    localEngineMenuRefresher?.();
  } else {
    installCloudNativeMenu();
  }
}

async function ensureLocalRendererOrigin(): Promise<string | null> {
  if (launchContext.mode === 'local' && launchContext.targetOrigin) {
    return launchContext.targetOrigin;
  }
  if (localRendererServer) {
    return localRendererServer.origin;
  }
  const webDistDir = resolveLocalWebDistDir();
  if (!webDistDir) {
    return null;
  }
  localRendererServer = await startLocalRendererServer(webDistDir);
  return localRendererServer.origin;
}

function getPreferredSystemLanguagesSafe(): string[] {
  try {
    return app.getPreferredSystemLanguages();
  } catch {
    return [];
  }
}

function getSystemDesktopLocale(): DesktopLocale {
  return resolveDesktopLocale(getPreferredSystemLanguagesSafe());
}

async function openConnectServerWindow(): Promise<void> {
  if (connectServerWindow && !connectServerWindow.isDestroyed()) {
    if (connectServerWindow.isMinimized()) connectServerWindow.restore();
    connectServerWindow.show();
    connectServerWindow.focus();
    return;
  }

  const origin = await ensureLocalRendererOrigin();
  const preferredLanguages = getPreferredSystemLanguagesSafe();
  const menuCopy = getDesktopMenuCopy(resolveDesktopLocale(preferredLanguages));
  const windowIcon = process.platform !== 'darwin' ? resolveDesktopIconPath('icon.png') : undefined;
  const win = new BrowserWindow({
    width: 980,
    height: 660,
    minWidth: 720,
    minHeight: 520,
    ...(windowIcon ? { icon: windowIcon } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    title: menuCopy.connectWindowTitle,
    webPreferences: {
      preload: resolveCloudPreloadScript(),
      additionalArguments: [serializePreferredSystemLanguagesArg(preferredLanguages)],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!origin || !url.startsWith(origin)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.on('closed', () => {
    if (connectServerWindow === win) {
      connectServerWindow = null;
    }
    // Release the loopback SPA server when running in full Local or Cloud mode.
    if ((useLocalEngine || launchContext.mode === 'cloud') && localRendererServer) {
      void localRendererServer.close();
      localRendererServer = null;
    }
  });

  connectServerWindow = win;
  if (origin) {
    void win.loadURL(`${origin}/login`);
  } else {
    void win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        '<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;padding:40px;color:#888;background:#111">' +
          '<p>Server connection UI bundle not found. Connect via CLI: <code>lodynest cloud connect &lt;uri&gt;</code>, or open <strong>Settings &rarr; About &rarr; Server</strong>.</p></body></html>'
      )}`
    );
  }
}

function navigateToNativeServerSettings(): void {
  if (useLocalEngine) {
    if (localEngineOpenAboutSettings) {
      localEngineOpenAboutSettings();
    } else {
      void openConnectServerWindow();
    }
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (launchContext.mode === 'local') {
    void mainWindow.webContents.executeJavaScript(`
      (() => {
        if (window.location.pathname !== '/login') {
          window.history.pushState({}, '', '/login');
          window.dispatchEvent(new PopStateEvent('popstate'));
        }
      })();
    `);
    return;
  }
  // Open LodyNest's standalone Settings -> Server Management tab directly (zero foreign popup windows)
  void mainWindow.webContents.executeJavaScript(`
    (() => {
      window.__LODYNEST_PENDING_SETTINGS_TAB__ = 'lodynest-server';
      const ev = new CustomEvent('lodynest:open-server-settings', { cancelable: true });
      window.dispatchEvent(ev);
      if (ev.defaultPrevented) return;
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

function buildServerMenuItems(locale?: DesktopLocale): Electron.MenuItemConstructorOptions[] {
  const snapshot = getLiveConnectionStateSnapshot();
  const hostSnap = embeddedHost.getSnapshot();
  const copy = getDesktopMenuCopy(locale ?? getSystemDesktopLocale());

  const hostMenuItems: Electron.MenuItemConstructorOptions[] =
    hostSnap.status === 'running'
      ? [
          {
            label: `${copy.hostServerRunningPrefix} (:${hostSnap.port})`,
            enabled: false,
          },
          {
            label: copy.hostServerStopLabel,
            click: () => {
              void embeddedHost.stop({ persistDisabled: true }).then(() => {
                if (isActiveLocalHostProfile) {
                  setClientMode('local');
                  relaunchIntoTarget({ mode: 'local' });
                }
              });
            },
          },
        ]
      : hostSnap.status === 'starting'
        ? [
            {
              label: copy.hostServerStartingLabel,
              enabled: false,
            },
          ]
        : [
            {
              label: copy.hostServerStartLabel,
              click: () => {
                void embeddedHost.start().catch((err) => {
                  console.error('[lodynest] Failed to start embedded server from menu:', err);
                });
              },
            },
          ];

  return [
    {
      label: copy.localModeLabel,
      type: 'radio',
      checked: snapshot.mode === 'local',
      click: () => {
        if (snapshot.mode !== 'local' || forceConnectServer) {
          setClientMode('local');
          relaunchIntoTarget({ mode: 'local' });
        }
      },
    },
    ...(snapshot.profiles.length > 0 ? [{ type: 'separator' as const }] : []),
    ...snapshot.profiles.map((p) => {
      let host = p.publicOrigin;
      try {
        host = new URL(p.publicOrigin).host;
      } catch {
        // Keep raw origin string if URL parsing fails
      }
      return {
        label: `${p.name} (${host})`,
        type: 'radio' as const,
        checked: snapshot.mode === 'cloud' && snapshot.activeProfileId === p.id,
        click: () => {
          if (snapshot.mode !== 'cloud' || snapshot.activeProfileId !== p.id) {
            setClientMode('cloud', { profileId: p.id });
            relaunchIntoTarget({ mode: 'cloud', profileId: p.id });
          }
        },
      };
    }),
    { type: 'separator' },
    ...hostMenuItems,
    { type: 'separator' },
    {
      label: copy.connectServerLabel,
      accelerator: 'CmdOrCtrl+Shift+K',
      click: () => {
        void openConnectServerWindow();
      },
    },
    {
      label: copy.manageServersInSettingsLabel,
      click: () => navigateToNativeServerSettings(),
    },
  ];
}

function installCloudNativeMenu(): void {
  const locale = getSystemDesktopLocale();
  const copy = getDesktopMenuCopy(locale);
  const serverSubmenu = buildServerMenuItems(locale);
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'LodyNest',
      submenu: [
        { label: copy.serverMenuLabel, submenu: serverSubmenu },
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

function registerIpcHandlers(): void {
  ipcMain.handle('lodynest:get-state', (evt) => {
    const live = getLiveConnectionStateSnapshot();
    if (
      connectServerWindow &&
      !connectServerWindow.isDestroyed() &&
      evt.sender === connectServerWindow.webContents
    ) {
      return {
        ...live,
        mode: 'local' as const,
        activeProfileId: null,
        activeOrigin: null,
      };
    }
    return live;
  });
  ipcMain.handle(
    'lodynest:connect-bootstrap',
    async (_evt, input: { uri: string; name?: string }) => {
      const profile = await connectProfileFromBootstrapUri({
        bootstrapUri: input.uri,
        name: input.name,
      });
      refreshNativeMenus();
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
    refreshNativeMenus();
    return { removed };
  });
  ipcMain.handle('lodynest:open-connect-server', async () => {
    await openConnectServerWindow();
  });
  ipcMain.handle(
    'lodynest:pick-directory',
    async (evt, input?: { defaultPath?: string; title?: string }) => {
      const owner =
        BrowserWindow.fromWebContents(evt.sender) ??
        BrowserWindow.getFocusedWindow() ??
        mainWindow ??
        undefined;
      const requestedPath =
        typeof input?.defaultPath === 'string' ? input.defaultPath.trim() : '';
      let defaultPath = app.getPath('home');
      if (requestedPath) {
        try {
          if (fs.existsSync(requestedPath)) {
            defaultPath = requestedPath;
          }
        } catch {
          // Fall back to home directory when requestedPath cannot be stat'd
        }
      }
      const options: Electron.OpenDialogOptions = {
        defaultPath,
        properties: ['openDirectory', 'createDirectory'],
        ...(typeof input?.title === 'string' && input.title.trim()
          ? { title: input.title.trim() }
          : {}),
      };
      const picked = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
      if (picked.canceled || picked.filePaths.length === 0) {
        return { canceled: true as const };
      }
      return { canceled: false as const, path: path.resolve(picked.filePaths[0]!) };
    }
  );
  ipcMain.handle('lodynest:migration:get-info', () => {
    const activeDataDir = launchContext.runtimeEnv.LODY_DATA_DIR || '';
    return {
      activeDataDir,
      activeMode: launchContext.mode,
      activeProfileId: launchContext.mode === 'cloud' ? launchContext.profile.id : null,
      isolated: true,
      installations: discoverDataInstallations(),
      lastOutcome: readLastMigrationOutcome(),
    };
  });
  ipcMain.handle('lodynest:migration:choose-dir', async () => {
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined;
    const picked = owner
      ? await dialog.showOpenDialog(owner, {
          properties: ['openDirectory', 'createDirectory'],
        })
      : await dialog.showOpenDialog({
          properties: ['openDirectory', 'createDirectory'],
        });
    if (picked.canceled || picked.filePaths.length === 0) {
      return { canceled: true as const };
    }
    const chosenDir = path.resolve(picked.filePaths[0]!);
    const kind = chosenDir.includes('.lodynest') ? ('lodynest' as const) : ('lody' as const);
    const installation = inspectDataDirectory({
      id: `custom:${chosenDir}`,
      kind,
      label: path.basename(chosenDir) || chosenDir,
      dataDir: chosenDir,
    });
    return { canceled: false as const, installation };
  });
  ipcMain.handle(
    'lodynest:migration:plan',
    (
      _evt,
      input: {
        sourceDir: string;
        targetDir: string;
        sourceWorkspaceId?: string;
        targetWorkspaceId?: string;
        includeFiles?: boolean;
      }
    ) => {
      const plan = planDataMigration(input);
      const activeDataDir = launchContext.runtimeEnv.LODY_DATA_DIR || '';
      const willRestartToApply =
        Boolean(activeDataDir) && isSameNormalizedDir(plan.targetDir, activeDataDir);
      return {
        ...plan,
        willRestartToApply,
        warnings: willRestartToApply
          ? plan.warnings.filter((w) => !w.includes('Target directory daemon is currently running'))
          : plan.warnings,
      };
    }
  );
  ipcMain.handle('lodynest:migration:execute', (_evt, input: DataMigrationApplyInput) => {
    const activeDataDir = launchContext.runtimeEnv.LODY_DATA_DIR || '';
    const isTargetActive =
      Boolean(activeDataDir) && isSameNormalizedDir(input.targetDir, activeDataDir);

    if (isTargetActive) {
      // Validate plan cleanly before scheduling restart so invalid requests return an inline error.
      planDataMigration(input);
      const { pendingPath } = getMigrationStatePaths();
      fs.mkdirSync(path.dirname(pendingPath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(pendingPath, `${JSON.stringify(input, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      const relaunchTarget =
        launchContext.mode === 'cloud'
          ? ({ mode: 'cloud', profileId: launchContext.profile.id } as const)
          : ({ mode: 'local' } as const);
      setTimeout(() => {
        relaunchIntoTarget(relaunchTarget);
      }, 120);
      return { status: 'restarting' as const };
    }

    const result = applyDataMigration(input);
    writeLastMigrationOutcome({ status: 'ok', result });
    return { status: 'done' as const, result };
  });
  ipcMain.handle('lodynest:migration:clear-last-result', () => {
    const { lastResultPath } = getMigrationStatePaths();
    try {
      fs.rmSync(lastResultPath, { force: true });
    } catch {
      // Ignore cleanup errors
    }
    return { cleared: true };
  });
  ipcMain.handle('lodynest:host:get-state', () => embeddedHost.getSnapshot());
  ipcMain.handle('lodynest:host:start', async (_evt, input?: DesktopStartHostInput) => {
    const snap = await embeddedHost.start(input);
    refreshNativeMenus();
    return snap;
  });
  ipcMain.handle('lodynest:host:stop', async () => {
    const snap = await embeddedHost.stop({ persistDisabled: true });
    refreshNativeMenus();
    if (isActiveLocalHostProfile) {
      setClientMode('local');
      setTimeout(() => {
        relaunchIntoTarget({ mode: 'local' });
      }, 150);
    }
    return snap;
  });
  ipcMain.handle(
    'lodynest:host:create-invite',
    async (_evt, input?: { maxUses?: number; ttlHours?: number }) => {
      return embeddedHost.createInvite(input);
    }
  );
  ipcMain.handle('lodynest:host:refresh-network', async () => {
    return embeddedHost.refreshNetwork();
  });
  ipcMain.handle('lodynest:host:connect-self', async () => {
    const target = await embeddedHost.prepareSelfConnectProfile();
    refreshNativeMenus();
    setTimeout(() => {
      relaunchIntoTarget({ mode: 'cloud', profileId: target.profileId });
    }, 120);
    return target;
  });
}

async function createCloudOrConnectWindow(): Promise<BrowserWindow> {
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
    localOrigin = (await ensureLocalRendererOrigin()) ?? undefined;
  }

  const allowedOrigin =
    launchContext.mode === 'cloud' ? launchContext.targetOrigin : localOrigin;

  const preferredLanguages = getPreferredSystemLanguagesSafe();
  const windowIcon = process.platform !== 'darwin' ? resolveDesktopIconPath('icon.png') : undefined;
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    ...(windowIcon ? { icon: windowIcon } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    title:
      launchContext.mode === 'cloud' ? `LodyNest — ${launchContext.profile.name}` : 'LodyNest',
    webPreferences: {
      preload: resolveCloudPreloadScript(),
      additionalArguments: [serializePreferredSystemLanguagesArg(preferredLanguages)],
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
    let showingFailureScreen = false;
    win.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3 || showingFailureScreen) return;
        showingFailureScreen = true;
        const html = renderCloudLoadFailureHtml({
          serverName: launchContext.profile.name,
          targetOrigin: validatedURL || launchContext.targetOrigin,
          errorDescription: `${errorDescription} (${errorCode})`,
          localRuntimeAvailable,
          locale: getSystemDesktopLocale(),
        });
        void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      }
    );
    win.webContents.on('did-start-navigation', (_event, url, _isInPlace, isMainFrame) => {
      if (isMainFrame && url.startsWith(launchContext.targetOrigin)) {
        showingFailureScreen = false;
      }
    });

    if (isActiveLocalHostProfile) {
      const menuCopy = getDesktopMenuCopy(getSystemDesktopLocale());
      const bootHtml = renderLocalHostBootingHtml({
        title: menuCopy.hostBootTitle,
        subtitle: menuCopy.hostBootSubtitle,
      });
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(bootHtml)}`);

      void embeddedHost
        .start()
        .then((snap) => {
          if (win.isDestroyed()) return;
          const origin = snap.localOrigin || launchContext.targetOrigin;
          void win.loadURL(origin);
        })
        .catch((err) => {
          if (win.isDestroyed()) return;
          const html = renderCloudLoadFailureHtml({
            serverName: launchContext.profile.name,
            targetOrigin: launchContext.targetOrigin,
            errorDescription: err instanceof Error ? err.message : String(err),
            localRuntimeAvailable,
            locale: getSystemDesktopLocale(),
          });
          void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        });
    } else {
      if (embeddedHost.getPreferences().enabled) {
        void embeddedHost.start().catch((err) => {
          console.warn('[lodynest] Failed to auto-start embedded server alongside remote cloud:', err);
        });
      }
      void win.loadURL(launchContext.targetOrigin);
    }
  } else if (localOrigin) {
    void win.loadURL(localOrigin);
  } else {
    void win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        '<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;padding:40px;color:#888;background:#111">' +
          '<p>Local renderer bundle not built yet. Run <code>npm run build:web</code> or connect a server via menu (LodyNest &rarr; Server) or CLI: <code>lodynest cloud connect &lt;uri&gt;</code>.</p></body></html>'
      )}`
    );
  }

  mainWindow = win;
  return win;
}

// Option B lifecycle: Embedded server + Convex + local Cloud Agent CLI live & die strictly
// with the Desktop process. Intercept `before-quit` once to tear down cleanly without orphans.
app.on('before-quit', (event) => {
  const snap = embeddedHost.getSnapshot();
  if (hostStoppedForQuit || snap.status === 'stopped') {
    return;
  }
  event.preventDefault();
  hostStoppedForQuit = true;
  void embeddedHost
    .stop({ persistDisabled: false })
    .catch((err) => {
      console.warn('[lodynest] Error during embedded server shutdown:', err);
    })
    .finally(() => {
      app.quit();
    });
});

app.on('will-quit', () => {
  if (localRendererServer) {
    void localRendererServer.close();
    localRendererServer = null;
  }
  if (runtimeArtifactsRelay) {
    void runtimeArtifactsRelay.close();
    runtimeArtifactsRelay = null;
    runtimeArtifactsRelayPromise = null;
  }
  if (pendingRelaunchArgs) {
    const args = pendingRelaunchArgs;
    pendingRelaunchArgs = null;
    app.relaunch({ args });
  }
});

if (useLocalEngine && localEngineEntry) {
  // Register LodyNest IPC handlers and menu/settings hooks BEFORE booting the embedded
  // upstream Lody Local Mode engine so Local Mode launches directly with zero server wall.
  registerIpcHandlers();
  setDesktopRuntimeHooks({
    buildServerMenuItems,
    registerMenuRefresher: (refresh) => {
      localEngineMenuRefresher = refresh;
    },
    registerOpenAboutSettings: (opener) => {
      localEngineOpenAboutSettings = opener;
    },
    ensureRuntimeArtifactsRelay,
    getRuntimeArtifactsRelayOrigin: () => runtimeArtifactsRelay?.origin ?? null,
    setRuntimeArtifactsRelayUpstream: (baseUrl) => {
      if (!isLoopbackUrl(baseUrl)) {
        pendingRelayUpstreamBaseUrl = baseUrl;
        runtimeArtifactsRelay?.setUpstreamBaseUrl(baseUrl);
      }
    },
    setRuntimeArtifactsRelayProxy: (proxyUrl) => {
      pendingRelayProxyUrl = proxyUrl;
      runtimeArtifactsRelay?.setFallbackProxyUrl(proxyUrl);
    },
  });
  void app.whenReady().then(() => {
    void ensureRuntimeArtifactsRelay();
    if (embeddedHost.getPreferences().enabled) {
      void embeddedHost.start().catch((err) => {
        console.warn('[lodynest] Failed to auto-start embedded server in Local Mode:', err);
      });
    }
  });
  nodeRequire(localEngineEntry);
} else {
  void app.whenReady().then(async () => {
    if (process.platform === 'darwin' && !app.isPackaged) {
      const macDockIcon = resolveDesktopIconPath('icon-mac.padded.png');
      if (macDockIcon) app.dock?.setIcon(macDockIcon);
    }
    registerIpcHandlers();
    installCloudNativeMenu();
    await createCloudOrConnectWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createCloudOrConnectWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
