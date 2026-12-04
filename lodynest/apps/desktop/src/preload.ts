import { contextBridge, ipcRenderer } from 'electron';

/**
 * Exposes the minimal, context-isolated LodyNest Desktop connection bridge to
 * Lody's native `LoginPage` footer and `Settings -> About -> Server` CompactSection.
 */
contextBridge.exposeInMainWorld('__LODYNEST_DESKTOP__', {
  getState: () => ipcRenderer.invoke('lodynest:get-state'),
  connectBootstrap: (input: { uri: string; name?: string }) =>
    ipcRenderer.invoke('lodynest:connect-bootstrap', input),
  switchMode: (target: { mode: 'local' } | { mode: 'cloud'; profileId: string }) =>
    ipcRenderer.invoke('lodynest:switch-mode', target),
  removeProfile: (profileId: string) =>
    ipcRenderer.invoke('lodynest:remove-profile', { profileId }),
});
