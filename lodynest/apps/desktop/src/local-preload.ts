/**
 * Local Mode Electron preload script for unified `LodyNest` Desktop.
 *
 * Loads the full upstream Lody preload (`window.__LODY_ELECTRON__`,
 * `window.__LODY_PLATFORM__`, `window.ipc`) AND exposes `window.__LODYNEST_DESKTOP__`
 * so `Settings -> About -> Server` works seamlessly while running locally.
 */
import '../../../../apps/electron/src/preload/index';
import { contextBridge, ipcRenderer } from 'electron';
import { readPreferredSystemLanguagesArg } from './desktop-i18n.ts';

const preferredSystemLanguages = readPreferredSystemLanguagesArg(process.argv);

const lodyNestBridge = {
  preferredSystemLanguages,
  getState: () => ipcRenderer.invoke('lodynest:get-state'),
  connectBootstrap: (input: { uri: string; name?: string }) =>
    ipcRenderer.invoke('lodynest:connect-bootstrap', input),
  switchMode: (target: { mode: 'local' } | { mode: 'cloud'; profileId: string }) =>
    ipcRenderer.invoke('lodynest:switch-mode', target),
  removeProfile: (profileId: string) =>
    ipcRenderer.invoke('lodynest:remove-profile', { profileId }),
  openConnectServer: () => ipcRenderer.invoke('lodynest:open-connect-server'),
  pickDirectory: (input?: { defaultPath?: string; title?: string }) =>
    ipcRenderer.invoke('lodynest:pick-directory', input),
  getMigrationInfo: () => ipcRenderer.invoke('lodynest:migration:get-info'),
  chooseMigrationDirectory: () => ipcRenderer.invoke('lodynest:migration:choose-dir'),
  planDataMigration: (input: {
    sourceDir: string;
    targetDir: string;
    sourceWorkspaceId?: string;
    targetWorkspaceId?: string;
    includeFiles?: boolean;
  }) => ipcRenderer.invoke('lodynest:migration:plan', input),
  executeDataMigration: (input: {
    sourceDir: string;
    targetDir: string;
    sourceWorkspaceId?: string;
    targetWorkspaceId?: string;
    includeFiles?: boolean;
    resolutions?: Record<string, string>;
    defaultConflictResolution?: string;
  }) => ipcRenderer.invoke('lodynest:migration:execute', input),
  clearLastMigrationResult: () => ipcRenderer.invoke('lodynest:migration:clear-last-result'),
  getHostState: () => ipcRenderer.invoke('lodynest:host:get-state'),
  startHost: (input?: {
    port?: number;
    name?: string;
    publicHost?: string;
    withLocalAgent?: boolean;
  }) => ipcRenderer.invoke('lodynest:host:start', input),
  stopHost: () => ipcRenderer.invoke('lodynest:host:stop'),
  createHostInvite: (input?: { maxUses?: number; ttlHours?: number }) =>
    ipcRenderer.invoke('lodynest:host:create-invite', input),
  refreshHostNetwork: () => ipcRenderer.invoke('lodynest:host:refresh-network'),
  connectSelfToHost: () => ipcRenderer.invoke('lodynest:host:connect-self'),
  onHostStateChange: (listener: (snapshot: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: unknown) => {
      listener(snapshot);
    };
    ipcRenderer.on('lodynest:host:state-changed', wrapped);
    return () => {
      ipcRenderer.removeListener('lodynest:host:state-changed', wrapped);
    };
  },
};

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('__LODYNEST_DESKTOP__', lodyNestBridge);
} else {
  (window as unknown as { __LODYNEST_DESKTOP__?: typeof lodyNestBridge }).__LODYNEST_DESKTOP__ =
    lodyNestBridge;
}
