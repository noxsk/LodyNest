import { contextBridge, ipcRenderer } from 'electron';
import { readPreferredSystemLanguagesArg } from './desktop-i18n.ts';

const preferredSystemLanguages = readPreferredSystemLanguagesArg(process.argv);

/**
 * Exposes the minimal, context-isolated LodyNest Desktop connection bridge to
 * Lody's native `LoginPage` footer, Connect Server modal, Cloud offline fallback,
 * and `Settings -> About -> Server` CompactSection.
 */
contextBridge.exposeInMainWorld('__LODYNEST_DESKTOP__', {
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
});
