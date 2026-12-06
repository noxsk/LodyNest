import type { MenuItemConstructorOptions } from 'electron';
import type { DesktopLocale } from './desktop-i18n.ts';

export interface LodyNestDesktopRuntimeHooks {
  buildServerMenuItems: (locale?: DesktopLocale) => MenuItemConstructorOptions[];
  registerMenuRefresher: (refresh: () => void) => void;
  registerOpenAboutSettings: (opener: (tab?: 'mesh' | 'server') => void) => void;
  ensureRuntimeArtifactsRelay?: () => Promise<string | null>;
  getRuntimeArtifactsRelayOrigin?: () => string | null;
  setRuntimeArtifactsRelayUpstream?: (baseUrl: string) => void;
  setRuntimeArtifactsRelayProxy?: (proxyUrl: string | undefined) => void;
}

export const LODYNEST_DESKTOP_HOOKS_KEY = '__LODYNEST_DESKTOP_HOOKS__';

export function setDesktopRuntimeHooks(hooks: LodyNestDesktopRuntimeHooks): void {
  (globalThis as Record<string, unknown>)[LODYNEST_DESKTOP_HOOKS_KEY] = hooks;
}

export function getDesktopRuntimeHooks(): LodyNestDesktopRuntimeHooks | undefined {
  return (globalThis as Record<string, unknown>)[LODYNEST_DESKTOP_HOOKS_KEY] as
    | LodyNestDesktopRuntimeHooks
    | undefined;
}
