/**
 * Active target-host CLI probe aliased over
 * `packages/components/src/atoms/local-probe.ts` strictly for `@lodynest/web-mesh`.
 *
 * Unlike upstream `local-probe.ts` (which gates on `window.__LODY_ELECTRON__ === true`),
 * this seam keeps `window.__LODY_ELECTRON__` false/undefined and resolves the target
 * machine identity for the currently active Mesh workspace (whether local Entry Node A
 * or remote Mesh peer B/C) via `/web/v1/bridge`.
 */
import { atom } from 'jotai';
import { atomEffect } from 'jotai-effect';
import type { ElectronCliState, MachineId } from '@lody/shared';
import { getMeshWebBridgeClient } from './ws-bridge-client';
import {
  getActiveMeshWorkspaceRoute,
  subscribeActiveMeshWorkspace,
  type WebMeshWorkspaceRoute,
} from './mesh-web-platform-provider';

export type LocalProbeResult = {
  ok: boolean;
  machineId?: string;
  workspaceId?: string;
  pid?: number;
  cliVersion?: string;
  homeDir?: string;
};

export const localProbeResultAtom = atom<LocalProbeResult | null>(null);
export const lastKnownLocalMachineIdAtom = atom<MachineId | null>(null);
export const localProbeAttemptedAtom = atom<boolean>(false);
export const localAgentEnabledAtom = atom<boolean | null>(null);
export const localCliStartingAtom = atom<boolean>(true);

function getMachineIdFromCliState(state: ElectronCliState): MachineId | null {
  const machineId = state.runtime?.machineId;
  if (typeof machineId !== 'string') return null;
  const trimmed = machineId.trim();
  return trimmed ? (trimmed as MachineId) : null;
}

function isCliStarting(state: ElectronCliState): boolean {
  if (!state.localAgentEnabled) return false;
  if (state.startupStage === 'ready') return false;
  return (
    state.phase === 'starting' ||
    state.phase === 'running' ||
    state.phase === 'degraded' ||
    state.phase === 'reconnecting'
  );
}

export const localMachineIdAtom = atom<MachineId | null>((get) => {
  const result = get(localProbeResultAtom);
  if (result?.machineId) return result.machineId as MachineId;
  return null;
});

export const localHomeDirAtom = atom<string | null>((get) => {
  const result = get(localProbeResultAtom);
  return result?.homeDir ?? null;
});

export const localProbeEffectAtom = atomEffect((_get, set) => {
  if (typeof window === 'undefined') {
    set(lastKnownLocalMachineIdAtom, null);
    set(localProbeResultAtom, null);
    set(localProbeAttemptedAtom, true);
    set(localAgentEnabledAtom, false);
    set(localCliStartingAtom, false);
    return undefined;
  }

  let cancelled = false;
  const bridge = getMeshWebBridgeClient();

  const applyState = (state: ElectronCliState, workspaceId?: string) => {
    if (cancelled) return;
    const machineId = getMachineIdFromCliState(state);
    const runtimeWithExtras = state.runtime as
      | (NonNullable<ElectronCliState['runtime']> & { homeDir?: string; cliVersion?: string; version?: string })
      | null
      | undefined;
    const stateHomeDir =
      typeof runtimeWithExtras?.homeDir === 'string'
        ? runtimeWithExtras.homeDir
        : typeof (state as ElectronCliState & { homeDir?: string }).homeDir === 'string'
          ? (state as ElectronCliState & { homeDir?: string }).homeDir
          : undefined;
    const cliVersion =
      typeof runtimeWithExtras?.cliVersion === 'string'
        ? runtimeWithExtras.cliVersion
        : typeof runtimeWithExtras?.version === 'string'
          ? runtimeWithExtras.version
          : undefined;
    if (!state.localAgentEnabled) set(lastKnownLocalMachineIdAtom, null);
    else if (machineId) set(lastKnownLocalMachineIdAtom, machineId);
    set(localAgentEnabledAtom, state.localAgentEnabled);
    set(
      localProbeResultAtom,
      state.localAgentEnabled && machineId
        ? {
            ok: true,
            machineId,
            ...(workspaceId ? { workspaceId } : {}),
            ...(typeof runtimeWithExtras?.pid === 'number' ? { pid: runtimeWithExtras.pid } : {}),
            ...(cliVersion ? { cliVersion } : {}),
            ...(stateHomeDir ? { homeDir: stateHomeDir } : {}),
          }
        : null
    );
    set(localProbeAttemptedAtom, true);
    set(localCliStartingAtom, isCliStarting(state));
  };

  const fetchForRoute = (route: WebMeshWorkspaceRoute | null) => {
    const workspaceId = route?.logicalId;
    if (route && route.machineId && route.cliOnline) {
      const now = Date.now();
      applyState(
        {
          phase: 'running',
          desiredState: 'running',
          startupStage: 'ready',
          connectivity: 'online',
          localAgentEnabled: true,
          updatedAtMs: now,
          preventSleepEnabled: false,
          runtime: {
            schemaVersion: 1,
            phase: 'running',
            startupStage: 'ready',
            connectivity: 'online',
            machineId: route.machineId,
            cliVersion: 'lodynest-mesh',
            pid: 0,
            updatedAtMs: now,
            issues: [],
          },
        } as ElectronCliState,
        workspaceId
      );
    }
    bridge.send('cli.subscribe', workspaceId ? { workspaceId } : null);
    void bridge
      .invoke<ElectronCliState>('cli.getState', workspaceId ? [{ workspaceId }] : [])
      .then((st) => applyState(st, workspaceId))
      .catch(() => {
        if (cancelled) return;
        set(localProbeResultAtom, null);
        set(localProbeAttemptedAtom, true);
        set(localAgentEnabledAtom, false);
        set(localCliStartingAtom, false);
      });
  };

  const unsubRoute = subscribeActiveMeshWorkspace((route) => {
    fetchForRoute(route);
  });
  const unsubPush = bridge.onPush('cli.state', (payload) => {
    applyState(payload as ElectronCliState, getActiveMeshWorkspaceRoute()?.logicalId);
  });

  return () => {
    cancelled = true;
    unsubRoute();
    unsubPush();
  };
});
