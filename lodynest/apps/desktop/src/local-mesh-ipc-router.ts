/**
 * Desktop Local Mode hybrid IPC router aliased over
 * `packages/components/src/lib/electron-ipc-client.ts` in `electron-local.vite.config.ts`.
 *
 * - For all local `lw_*` workspaces (and all non-Mesh IPCs): delegates 100% directly to
 *   upstream Electron `window.ipc` with zero behavior change.
 * - For remote Mesh workspaces (`mesh:<prefix>:<wsId>`): transparently routes Loro Data
 *   Plane v7 frames, `/session-control`, `/machine-rpc`, and `/local-project-control`
 *   through `window.__LODYNEST_DESKTOP__.meshIpc*` -> `DesktopMeshManager` -> `MeshPeerRouter`.
 */
import type {
  ElectronPublicBrowserBounds,
  ElectronPublicBrowserInteraction,
  ElectronPublicBrowserState,
  IpcPushMap,
  IpcSendMap,
  SendLocalSessionControlResult,
} from '@lody/shared/electron-ipc';
import type { LocalSessionControlRequest, LocalSessionControlResponse } from '@lody/shared';
import { LocalSessionControlResponseSchema } from '@lody/shared/message-schemas';
import {
  createLodyIpcProxy as upstreamCreateLodyIpcProxy,
  getElectronIpcBridgeOverride as upstreamGetElectronIpcBridgeOverride,
  getPublicBrowserBridge as upstreamGetPublicBrowserBridge,
  hasNativeWorkspaceMetaBridge as upstreamHasNativeWorkspaceMetaBridge,
  onIpcEvent as upstreamOnIpcEvent,
  sendIpc as upstreamSendIpc,
  setElectronIpcBridgeOverride as upstreamSetElectronIpcBridgeOverride,
  type IpcServices,
  type LodyIpcInvokeBridge,
} from '@lody-upstream/lib/electron-ipc-client';
import { getDesktopBridge } from '../../web/src/desktop-bridge';

export type { IpcServices, LodyIpcInvokeBridge };
export {
  upstreamCreateLodyIpcProxy as createLodyIpcProxy,
  upstreamGetElectronIpcBridgeOverride as getElectronIpcBridgeOverride,
  upstreamHasNativeWorkspaceMetaBridge as hasNativeWorkspaceMetaBridge,
  upstreamSetElectronIpcBridgeOverride as setElectronIpcBridgeOverride,
};

function isMeshWorkspaceId(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('mesh:');
}

function extractNativeWorkspaceMetaWorkspaceId(args: unknown[]): string | null {
  const first = args[0];
  if (typeof first === 'string') return first;
  if (first && typeof first === 'object' && 'workspaceId' in first) {
    const ws = (first as { workspaceId?: unknown }).workspaceId;
    return typeof ws === 'string' ? ws : null;
  }
  return null;
}

/**
 * Remote Mesh workspaces (`mesh:<prefix>:<wsId>`) live on a peer machine and sync over
 * Data Plane v7 rather than this device's local native `loro-repo-rs` host process.
 * Returning `false` on capability probes keeps remote Mesh workspaces cleanly on Mesh
 * Data Plane v7 while local `lw_*` workspaces use full native Meta & native Roost.
 */
function resolveMeshNativeWorkspaceMetaFallback(
  channel: string,
  args: unknown[]
): { handled: true; value: unknown } | { handled: false } {
  if (!channel.startsWith('nativeWorkspaceMeta.')) return { handled: false };
  const workspaceId = extractNativeWorkspaceMetaWorkspaceId(args);
  if (!isMeshWorkspaceId(workspaceId)) return { handled: false };
  if (
    channel === 'nativeWorkspaceMeta.available' ||
    channel === 'nativeWorkspaceMeta.roostSupported' ||
    channel === 'nativeWorkspaceMeta.ownsTodayPages' ||
    channel === 'nativeWorkspaceMeta.needsLegacy' ||
    channel === 'nativeWorkspaceMeta.needsLegacyDoc'
  ) {
    return { handled: true, value: false };
  }
  return { handled: false };
}

function shouldRouteInvokeOverMesh(channel: string, args: unknown[]): boolean {
  if (channel === 'sessionControl.send') {
    const payload = args[0] as { message?: { workspaceId?: unknown } } | undefined;
    return isMeshWorkspaceId(payload?.message?.workspaceId);
  }
  if (channel === 'sessionControl.automation') {
    const payload = args[0] as { workspaceId?: unknown } | undefined;
    return isMeshWorkspaceId(payload?.workspaceId);
  }
  if (channel === 'machineRpc.send') {
    const req = args[0] as { workspaceId?: unknown } | undefined;
    return isMeshWorkspaceId(req?.workspaceId);
  }
  if (channel.startsWith('localProjects.') && channel !== 'localProjects.selectDirectory') {
    if (channel === 'localProjects.control') {
      const req = args[0] as { workspaceId?: unknown } | undefined;
      return isMeshWorkspaceId(req?.workspaceId);
    }
    if (
      channel === 'localProjects.syncHistory' ||
      channel === 'localProjects.importHistory' ||
      channel === 'localProjects.resolveHistoryConflict'
    ) {
      return isMeshWorkspaceId(args[1]);
    }
    return isMeshWorkspaceId(args[0]);
  }
  return false;
}

const hybridBridge: LodyIpcInvokeBridge = {
  invoke: async (channel: string, ...args: unknown[]) => {
    const nativeFallback = resolveMeshNativeWorkspaceMetaFallback(channel, args);
    if (nativeFallback.handled) {
      return nativeFallback.value;
    }
    const desktop = getDesktopBridge();
    if (desktop?.meshIpcInvoke && shouldRouteInvokeOverMesh(channel, args)) {
      return await desktop.meshIpcInvoke(channel, args);
    }
    const override = upstreamGetElectronIpcBridgeOverride();
    if (override) {
      return await override.invoke(channel, ...args);
    }
    const rawIpc = typeof window !== 'undefined' ? window.ipc : null;
    if (!rawIpc) {
      throw new Error(`Electron IPC unavailable for channel ${channel}`);
    }
    return await rawIpc.invoke(channel, ...args);
  },
};

let cachedServices: IpcServices | null = null;

export function getIpcServices(): IpcServices | null {
  if (typeof window === 'undefined' || (!window.ipc && !upstreamGetElectronIpcBridgeOverride())) {
    return null;
  }
  if (!cachedServices) {
    cachedServices = upstreamCreateLodyIpcProxy<IpcServices>(hybridBridge);
  }
  return cachedServices;
}

export function onIpcEvent<K extends keyof IpcPushMap>(
  channel: K,
  handler: (payload: IpcPushMap[K]) => void
): () => void {
  const unsubUpstream = upstreamOnIpcEvent(channel, handler);
  const desktop = getDesktopBridge();
  if (
    !desktop?.onMeshIpcPush ||
    (channel !== 'loro.event' && channel !== 'sessionControl.response')
  ) {
    return unsubUpstream;
  }
  const unsubMesh = desktop.onMeshIpcPush((pushChannel, payload) => {
    if (pushChannel === channel) {
      handler(payload as IpcPushMap[K]);
    }
  });
  return () => {
    unsubUpstream();
    unsubMesh();
  };
}

export function sendIpc<K extends keyof IpcSendMap>(channel: K, payload: IpcSendMap[K]): void {
  const desktop = getDesktopBridge();
  if (channel === 'loro.subscribe' && desktop?.meshIpcSend) {
    void desktop.meshIpcSend('loro.subscribe', null).catch(() => {});
  }
  if (
    channel === 'loro.send' &&
    desktop?.meshIpcSend &&
    payload &&
    typeof payload === 'object' &&
    isMeshWorkspaceId((payload as { workspaceId?: unknown }).workspaceId)
  ) {
    void desktop.meshIpcSend('loro.send', payload).catch(() => {});
    return;
  }
  upstreamSendIpc(channel, payload);
}

export async function sendLocalSessionControl(
  message: LocalSessionControlRequest,
  onResponse?: (response: LocalSessionControlResponse) => void
): Promise<SendLocalSessionControlResult> {
  const services = getIpcServices();
  if (!services) return { ok: false, error: 'ipc_unavailable' };
  const requestId = crypto.randomUUID();
  const stop = onIpcEvent('sessionControl.response', (event) => {
    if (event.requestId !== requestId) return;
    const parsed = LocalSessionControlResponseSchema.safeParse(event.response, { jitless: true });
    if (parsed.success) onResponse?.(parsed.data as LocalSessionControlResponse);
  });
  try {
    return await services.sessionControl.send({ requestId, message });
  } finally {
    stop();
  }
}

export function getPublicBrowserBridge(): ReturnType<typeof upstreamGetPublicBrowserBridge> {
  return upstreamGetPublicBrowserBridge();
}

export type {
  ElectronPublicBrowserBounds,
  ElectronPublicBrowserInteraction,
  ElectronPublicBrowserState,
};
