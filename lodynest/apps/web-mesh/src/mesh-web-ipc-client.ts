/**
 * Virtual Electron IPC shim aliased over `packages/components/src/lib/electron-ipc-client.ts`
 * strictly for `@lodynest/web-mesh`.
 *
 * Routes allowed Local Data Plane v7, Session Control, Machine RPC, Local Projects,
 * CLI Probe, and Platform snapshot channels over `/web/v1/bridge` (WSS), maps safe
 * browser utilities (`notifications`, `image`, `window.openExternal`), and fails closed
 * on disabled features (`terminal.*`, `publicBrowser.*`, OS-local Electron channels).
 */
import type {
  IpcPushMap,
  IpcSendMap,
  SendLocalSessionControlResult,
} from '@lody/shared/electron-ipc';
import type { LocalSessionControlRequest, LocalSessionControlResponse } from '@lody/shared';
import { LocalSessionControlResponseSchema } from '@lody/shared/message-schemas';
import type { ElectronIpcServices } from '../../../../apps/electron/src/main/ipc/register-services';
import { getMeshWebBridgeClient } from './ws-bridge-client';

export type IpcServices = ElectronIpcServices;

export type LodyIpcInvokeBridge = {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
};

const DISABLED_PREFIXES = ['terminal.', 'publicBrowser.', 'updater.', 'e2ee.', 'auth.', 'storageGuard.'];
const DISABLED_EXACT = new Set([
  'localProjects.selectDirectory',
  'app.revealLocalPath',
  'app.openInIde',
  'app.relaunchForNativeEngine',
  'app.revealTodayWindow',
  'app.updateTodayCompanion',
  'app.setActiveTodayWorkspace',
  'app.prepareDetachedPanelWindow',
  'app.updateDetachedPanelWindow',
]);

function isDisabledChannel(channel: string): boolean {
  if (DISABLED_EXACT.has(channel)) return true;
  return DISABLED_PREFIXES.some((p) => channel.startsWith(p));
}

function handleLocalBrowserChannel(channel: string, args: unknown[]): { handled: true; value: Promise<unknown> } | { handled: false } {
  if (channel === 'notifications.show') {
    const opts = (args[0] ?? {}) as { title?: string; body?: string };
    return {
      handled: true,
      value: (async () => {
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          new Notification(opts.title || 'LodyNest', { body: opts.body || '' });
        }
        return { ok: true };
      })(),
    };
  }
  if (channel === 'notifications.setBadgeCount' || channel === 'notifications.bounce') {
    return { handled: true, value: Promise.resolve({ ok: true }) };
  }
  if (channel === 'notifications.getPermissionStatus') {
    const perm = typeof Notification !== 'undefined' ? Notification.permission : 'denied';
    return { handled: true, value: Promise.resolve(perm) };
  }
  if (channel === 'notifications.showSessionCompletion') {
    return { handled: true, value: Promise.resolve({ shown: false, reason: 'web_mode' }) };
  }
  if (channel === 'notifications.openSystemSettings') {
    return { handled: true, value: Promise.resolve({ opened: false, platform: 'web' }) };
  }
  if (channel === 'window.openExternal') {
    const rawUrl = String(args[0] ?? '');
    return {
      handled: true,
      value: (async () => {
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
            window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
          }
        } catch {
          // Reject malformed URLs silently
        }
        return { ok: true };
      })(),
    };
  }
  if (channel === 'image.copyToClipboard') {
    const payload = (args[0] ?? {}) as { dataUrl?: string };
    return {
      handled: true,
      value: (async () => {
        if (payload.dataUrl && navigator.clipboard && 'ClipboardItem' in window) {
          const res = await fetch(payload.dataUrl);
          const blob = await res.blob();
          await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
          return { ok: true };
        }
        return { ok: false, error: 'clipboard_unavailable' };
      })(),
    };
  }
  if (channel === 'image.saveToFile') {
    const payload = (args[0] ?? {}) as { dataUrl?: string; filename?: string };
    return {
      handled: true,
      value: (async () => {
        if (!payload.dataUrl) return { canceled: true };
        const a = document.createElement('a');
        a.href = payload.dataUrl;
        a.download = payload.filename || 'image.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        return { canceled: false };
      })(),
    };
  }
  if (channel === 'nativeWorkspaceMeta.available') {
    return { handled: true, value: Promise.resolve(false) };
  }
  if (channel === 'cli.getAutoStartEnabled') {
    return { handled: true, value: Promise.resolve({ enabled: false }) };
  }
  if (channel === 'cli.getOutputBacklog') {
    return { handled: true, value: Promise.resolve([]) };
  }
  if (channel === 'machineRpc.isLocalFileMachine') {
    return { handled: true, value: Promise.resolve(false) };
  }
  if (channel === 'machineRpc.previewFile' || channel === 'machineRpc.openHtmlPreview') {
    return { handled: true, value: Promise.resolve(null) };
  }
  if (channel === 'app.getFullscreen') {
    return { handled: true, value: Promise.resolve(false) };
  }
  if (channel === 'app.getDevbarConfig') {
    return { handled: true, value: Promise.resolve({ enabled: false }) };
  }
  if (channel === 'app.getLinkInstallations') {
    return { handled: true, value: Promise.resolve([]) };
  }
  if (channel === 'app.collectNativeDiagnostics') {
    return { handled: true, value: Promise.resolve(null) };
  }
  if (
    channel === 'app.setNativeTheme' ||
    channel === 'app.setStartupThemeSource' ||
    channel === 'app.setLanguage' ||
    channel === 'app.notifyRendererMounted' ||
    channel === 'app.completeOnboarding' ||
    channel === 'app.reportRendererFatalError' ||
    channel === 'app.setWindowWarmup' ||
    channel === 'app.setPreventSleepEnabled' ||
    channel === 'app.setGlobalShortcutsSuspended'
  ) {
    return { handled: true, value: Promise.resolve({ ok: true }) };
  }
  if (channel === 'app.requestRendererReload') {
    return {
      handled: true,
      value: Promise.resolve().then(() => {
        window.location.reload();
        return { ok: true };
      }),
    };
  }
  return { handled: false };
}

const virtualBridge: LodyIpcInvokeBridge = {
  invoke: async (channel: string, ...args: unknown[]) => {
    if (isDisabledChannel(channel)) {
      throw new Error(`Channel "${channel}" is not available in LodyNest Web`);
    }
    const local = handleLocalBrowserChannel(channel, args);
    if (local.handled) return await local.value;
    return await getMeshWebBridgeClient().invoke(channel, args);
  },
};

export function createLodyIpcProxy<T extends Record<string, object> = IpcServices>(
  ipc: LodyIpcInvokeBridge | null | undefined
): T | null {
  if (!ipc) return null;
  const cache = new Map<string, object>();
  return new Proxy({} as T, {
    get(_target, groupName) {
      if (typeof groupName !== 'string' || groupName === 'then') return undefined;
      // Native Workspace Meta SQLite/FS IPC does not exist in Web; returning undefined
      // keeps `Boolean(getIpcServices()?.nativeWorkspaceMeta)` cleanly false.
      if (groupName === 'nativeWorkspaceMeta') return undefined;
      let group = cache.get(groupName);
      if (!group) {
        group = new Proxy(
          {},
          {
            get(_g, methodName) {
              if (typeof methodName !== 'string' || methodName === 'then') return undefined;
              return (...args: unknown[]) => ipc.invoke(`${groupName}.${methodName}`, ...args);
            },
          }
        );
        cache.set(groupName, group);
      }
      return group;
    },
  });
}

let cachedServices: IpcServices | null = null;

export function getIpcServices(): IpcServices | null {
  if (typeof window === 'undefined') return null;
  if (!cachedServices) {
    cachedServices = createLodyIpcProxy<IpcServices>(virtualBridge);
  }
  return cachedServices;
}

export function onIpcEvent<K extends keyof IpcPushMap>(
  channel: K,
  handler: (payload: IpcPushMap[K]) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  return getMeshWebBridgeClient().onPush(channel, (payload) => {
    handler(payload as IpcPushMap[K]);
  });
}

export function sendIpc<K extends keyof IpcSendMap>(channel: K, payload: IpcSendMap[K]): void {
  if (typeof window === 'undefined') return;
  if (isDisabledChannel(channel)) return;
  getMeshWebBridgeClient().send(channel, payload);
}

export async function sendLocalSessionControl(
  message: LocalSessionControlRequest,
  onResponse?: (response: LocalSessionControlResponse) => void
): Promise<SendLocalSessionControlResult> {
  const services = getIpcServices();
  if (!services) return { ok: false, error: 'ipc_unavailable' };
  const requestId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `sc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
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

/** Remote Dev Server preview proxy is explicitly disabled in LodyNest Web (matching official Lody Web). */
export function getPublicBrowserBridge(): null {
  return null;
}
