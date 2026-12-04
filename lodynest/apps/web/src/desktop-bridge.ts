/**
 * Typed bridge injected by `@lodynest/desktop` preload (`window.__LODYNEST_DESKTOP__`).
 * Absent in regular web browsers so components gracefully degrade to single-origin Web mode.
 */
export interface DesktopServerProfileSummary {
  id: string;
  name: string;
  publicOrigin: string;
  tailscaleOrigin?: string;
  caFingerprintHuman: string;
  preferTailscale: boolean;
}

export interface DesktopConnectionState {
  mode: 'local' | 'cloud';
  activeProfileId: string | null;
  activeOrigin: string | null;
  profiles: DesktopServerProfileSummary[];
}

export interface LodyNestDesktopBridge {
  getState(): Promise<DesktopConnectionState>;
  connectBootstrap(input: { uri: string; name?: string }): Promise<DesktopServerProfileSummary>;
  switchMode(target: { mode: 'local' } | { mode: 'cloud'; profileId: string }): Promise<void>;
  removeProfile(profileId: string): Promise<{ removed: boolean }>;
}

declare global {
  interface Window {
    __LODYNEST_DESKTOP__?: LodyNestDesktopBridge;
  }
}

export function getDesktopBridge(): LodyNestDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return window.__LODYNEST_DESKTOP__ ?? null;
}
