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
  getMeshState: () => ipcRenderer.invoke('lodynest:mesh:get-state'),
  createMeshNetwork: (input: unknown) => ipcRenderer.invoke('lodynest:mesh:create', input),
  startMesh: () => ipcRenderer.invoke('lodynest:mesh:start'),
  stopMesh: () => ipcRenderer.invoke('lodynest:mesh:stop'),
  upgradeMeshToTeam: (input: unknown) => ipcRenderer.invoke('lodynest:mesh:upgrade-team', input),
  startMeshPairing: (input?: unknown) => ipcRenderer.invoke('lodynest:mesh:start-pairing', input),
  approveMeshPairing: () => ipcRenderer.invoke('lodynest:mesh:approve-pairing'),
  joinMeshWithCode: (input: unknown) => ipcRenderer.invoke('lodynest:mesh:join', input),
  createMeshTeamInvite: (input: unknown) =>
    ipcRenderer.invoke('lodynest:mesh:create-team-invite', input),
  upsertMeshGrant: (input: unknown) => ipcRenderer.invoke('lodynest:mesh:upsert-grant', input),
  revokeMeshGrant: (grantId: string) => ipcRenderer.invoke('lodynest:mesh:revoke-grant', { grantId }),
  blockMeshPeer: (deviceId: string, reason?: string) =>
    ipcRenderer.invoke('lodynest:mesh:block-peer', { deviceId, reason }),
  unblockMeshPeer: (deviceId: string) =>
    ipcRenderer.invoke('lodynest:mesh:unblock-peer', { deviceId }),
  refreshMeshWorkspaces: () => ipcRenderer.invoke('lodynest:mesh:refresh-workspaces'),
  updateMeshConnectionAddresses: (input: unknown) =>
    ipcRenderer.invoke('lodynest:mesh:update-connection-addresses', input),
  enableMeshWeb: (input?: unknown) => ipcRenderer.invoke('lodynest:mesh:web:enable', input),
  disableMeshWeb: () => ipcRenderer.invoke('lodynest:mesh:web:disable'),
  setMeshWebPassword: (password: string) =>
    ipcRenderer.invoke('lodynest:mesh:web:set-password', { password }),
  setMeshWebAuthMode: (input: { mode: string; newPassword?: string }) =>
    ipcRenderer.invoke('lodynest:mesh:web:set-auth-mode', input),
  setMeshWebPasskeyRpConfig: (input: { rpId?: string | null; rpName?: string | null }) =>
    ipcRenderer.invoke('lodynest:mesh:web:set-rp-config', input),
  createMeshWebEnrollLink: (input?: unknown) =>
    ipcRenderer.invoke('lodynest:mesh:web:create-enroll-link', input),
  revokeMeshWebPasskey: (credentialId: string) =>
    ipcRenderer.invoke('lodynest:mesh:web:revoke-passkey', { credentialId }),
  revokeMeshWebSession: (sessionId: string) =>
    ipcRenderer.invoke('lodynest:mesh:web:revoke-session', { sessionId }),
  revokeAllMeshWebSessions: () => ipcRenderer.invoke('lodynest:mesh:web:revoke-all-sessions'),
  setMeshWebCustomTlsCert: (input: { certPath: string | null; keyPath: string | null }) =>
    ipcRenderer.invoke('lodynest:mesh:web:set-tls-cert', input),
  resetMeshWebAuth: (input?: { newPassword?: string; keepEnabled?: boolean }) =>
    ipcRenderer.invoke('lodynest:mesh:web:reset-auth', input),
  meshIpcInvoke: (channel: string, args: unknown[] = []) =>
    ipcRenderer.invoke('lodynest:mesh:ipc-invoke', { channel, args }),
  meshIpcSend: (channel: string, payload: unknown) =>
    ipcRenderer.invoke('lodynest:mesh:ipc-send', { channel, payload }),
  onMeshIpcPush: (listener: (channel: string, payload: unknown) => void) => {
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      msg: { channel?: string; payload?: unknown }
    ) => {
      if (typeof msg?.channel === 'string') {
        listener(msg.channel, msg.payload);
      }
    };
    ipcRenderer.on('lodynest:mesh:ipc-push', wrapped);
    return () => {
      ipcRenderer.removeListener('lodynest:mesh:ipc-push', wrapped);
    };
  },
  onMeshStateChange: (listener: (snapshot: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: unknown) => {
      listener(snapshot);
    };
    ipcRenderer.on('lodynest:mesh:state-changed', wrapped);
    return () => {
      ipcRenderer.removeListener('lodynest:mesh:state-changed', wrapped);
    };
  },
};

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('__LODYNEST_DESKTOP__', lodyNestBridge);
} else {
  (window as unknown as { __LODYNEST_DESKTOP__?: typeof lodyNestBridge }).__LODYNEST_DESKTOP__ =
    lodyNestBridge;
}
