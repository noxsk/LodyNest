/**
 * Multi-device Mesh `PlatformProvider` aliased over
 * `packages/components/src/providers/local-platform-provider.ts` strictly for `@lodynest/web-mesh`.
 *
 * Fetches all reachable local + own-remote + shared-with-me + offline-replica Mesh
 * workspaces through `/web/v1/bridge`, lets the user seamlessly switch workspaces
 * across devices from Lody's native sidebar, and notifies `mesh-web-probe.ts` so
 * `WorkspaceTargetRouter` points at the active workspace's target host machine.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  createLocalIdentity,
  createStaticStore,
  createStore,
  LOCAL_PLATFORM_CAPABILITIES,
  type MutableStore,
  type PlatformProvider,
  type PlatformSessionState,
  type PlatformWorkspaces,
  type ReadonlyStore,
  type WorkspaceSummary,
  type WorkspacesState,
} from '@lody/platform';
import { useStoreValue } from '@lody/platform/react';
import { isLocalAppPlatform } from '@/lib/app-platform';
import { getMeshWebBridgeClient } from './ws-bridge-client';

export const LOCAL_WORKSPACE_FALLBACK_SLUG = 'local';

export interface WebMeshWorkspaceRoute {
  logicalId: string;
  realWorkspaceId: string;
  hostDeviceId: string;
  hostDeviceName: string;
  machineId: string | null;
  name: string;
  slug: string;
  role: string;
  originKind: 'local' | 'own-remote' | 'shared-with-me';
  cliOnline: boolean;
  replicaAvailable: boolean;
  readOnly: boolean;
}

const REFRESH_INTERVAL_MS = 15_000;

let cachedProvider: PlatformProvider | null = null;
let cachedSessionStore: MutableStore<PlatformSessionState> | null = null;
let cachedWorkspacesStore: MutableStore<WorkspacesState> | null = null;
let latestRoutes: WebMeshWorkspaceRoute[] = [];
let pollingStarted = false;
let retrySnapshot: (() => void) | undefined;

const activeRouteListeners = new Set<(route: WebMeshWorkspaceRoute | null) => void>();

const CLOUD_WORKSPACES_STORE: ReadonlyStore<WorkspacesState> = createStaticStore({
  status: 'loading',
} as WorkspacesState);

function getActiveWorkspaceIdFromStore(): string | null {
  const cur = cachedWorkspacesStore?.get();
  return cur?.status === 'ready' ? cur.activeWorkspaceId : null;
}

export function getActiveMeshWorkspaceRoute(): WebMeshWorkspaceRoute | null {
  const activeId = getActiveWorkspaceIdFromStore();
  if (!activeId) return latestRoutes[0] ?? null;
  return latestRoutes.find((r) => r.logicalId === activeId) ?? latestRoutes[0] ?? null;
}

function notifyActiveRouteChanged(): void {
  const route = getActiveMeshWorkspaceRoute();
  for (const listener of activeRouteListeners) {
    try {
      listener(route);
    } catch {
      // Isolate listener errors
    }
  }
}

export function subscribeActiveMeshWorkspace(
  listener: (route: WebMeshWorkspaceRoute | null) => void
): () => void {
  activeRouteListeners.add(listener);
  listener(getActiveMeshWorkspaceRoute());
  return () => {
    activeRouteListeners.delete(listener);
  };
}

export function useActiveMeshWorkspaceRoute(): WebMeshWorkspaceRoute | null {
  const [route, setRoute] = useState<WebMeshWorkspaceRoute | null>(() => getActiveMeshWorkspaceRoute());
  useEffect(() => subscribeActiveMeshWorkspace(setRoute), []);
  return route;
}

function getSlugFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/^\/([^/]+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return match[1]!;
  }
}

function applyRoutesToStore(
  workspacesStore: MutableStore<WorkspacesState>,
  routes: WebMeshWorkspaceRoute[]
): void {
  latestRoutes = routes;
  const summaries: WorkspaceSummary[] = routes.map((r) => ({
    id: r.logicalId,
    name: r.name,
    slug: r.slug || r.logicalId,
    role: r.role || 'owner',
  }));
  const current = workspacesStore.get();
  const prevActive = current.status === 'ready' ? current.activeWorkspaceId : null;
  const urlSlug = !prevActive ? getSlugFromLocation() : null;
  const urlMatched = urlSlug ? summaries.find((w) => w.slug === urlSlug)?.id : null;
  const activeWorkspaceId =
    prevActive && summaries.some((w) => w.id === prevActive)
      ? prevActive
      : (urlMatched ?? summaries[0]?.id ?? null);

  workspacesStore.set({
    status: 'ready',
    workspaces: summaries,
    activeWorkspaceId,
  });
  notifyActiveRouteChanged();
}

function startMeshWebSnapshotPolling(
  sessionStore: MutableStore<PlatformSessionState>,
  workspacesStore: MutableStore<WorkspacesState>
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 1_000;
  let inFlight = false;
  let initialized = false;

  const poll = async (): Promise<void> => {
    if (inFlight) return;
    clearTimeout(timer);
    inFlight = true;
    try {
      const bridge = getMeshWebBridgeClient();
      const snapshot = await bridge.invoke<{
        userId: string;
        workspace: { workspaceId: string; name: string; slug: string; role: string };
        workspaces?: WebMeshWorkspaceRoute[];
      } | null>('localPlatform.getSnapshot');

      if (!snapshot) {
        if (!initialized) {
          timer = setTimeout(() => void poll(), retryDelay);
          retryDelay = Math.min(retryDelay * 1.5, 10_000);
        } else {
          timer = setTimeout(() => void poll(), REFRESH_INTERVAL_MS);
        }
        return;
      }

      const routes: WebMeshWorkspaceRoute[] =
        Array.isArray(snapshot.workspaces) && snapshot.workspaces.length > 0
          ? snapshot.workspaces
          : [
              {
                logicalId: snapshot.workspace.workspaceId,
                realWorkspaceId: snapshot.workspace.workspaceId,
                hostDeviceId: 'local',
                hostDeviceName: 'Entry Node',
                machineId: null,
                name: snapshot.workspace.name,
                slug: snapshot.workspace.slug,
                role: snapshot.workspace.role,
                originKind: 'local',
                cliOnline: true,
                replicaAvailable: false,
                readOnly: false,
              },
            ];

      sessionStore.set({
        status: 'authenticated',
        user: { id: snapshot.userId, name: 'LodyNest Web' },
      });
      applyRoutesToStore(workspacesStore, routes);
      initialized = true;
      retryDelay = 1_000;
      timer = setTimeout(() => void poll(), REFRESH_INTERVAL_MS);
    } catch (error) {
      if (!initialized) {
        const message = error instanceof Error ? error.message : String(error);
        workspacesStore.set({ status: 'error', message });
      }
      timer = setTimeout(() => void poll(), retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
    } finally {
      inFlight = false;
    }
  };

  const bridge = getMeshWebBridgeClient();
  bridge.onStateChange((state) => {
    if (state === 'connected' && !inFlight) {
      retryDelay = 1_000;
      void poll();
    }
  });

  void poll();
  return () => void poll();
}

function getLocalWorkspacesStore(): MutableStore<WorkspacesState> {
  if (!cachedWorkspacesStore) {
    cachedWorkspacesStore = createStore<WorkspacesState>({ status: 'loading' });
  }
  return cachedWorkspacesStore;
}

function getLocalSessionStore(): MutableStore<PlatformSessionState> {
  if (!cachedSessionStore) {
    cachedSessionStore = createStore<PlatformSessionState>({ status: 'loading' });
  }
  return cachedSessionStore;
}

function ensurePolling(): void {
  if (pollingStarted) return;
  pollingStarted = true;
  retrySnapshot = startMeshWebSnapshotPolling(getLocalSessionStore(), getLocalWorkspacesStore());
}

export function retryLocalPlatformSnapshot(): void {
  if (isLocalAppPlatform()) retrySnapshot?.();
}

function createMeshWebWorkspaces(state: MutableStore<WorkspacesState>): PlatformWorkspaces {
  return {
    state,
    setActive: (workspaceId) => {
      const current = state.get();
      if (current.status !== 'ready') {
        return Promise.reject(new Error('Workspaces are not ready yet'));
      }
      if (!current.workspaces.some((w) => w.id === workspaceId)) {
        return Promise.reject(new Error(`Workspace ${workspaceId} not found in Mesh catalog`));
      }
      if (current.activeWorkspaceId !== workspaceId) {
        state.set({
          ...current,
          activeWorkspaceId: workspaceId,
        });
        notifyActiveRouteChanged();
      }
      return Promise.resolve();
    },
  };
}

export function getLocalPlatformProvider(): PlatformProvider {
  if (!cachedProvider) {
    const sessionStore = getLocalSessionStore();
    const workspacesStore = getLocalWorkspacesStore();
    cachedProvider = {
      kind: 'local',
      identity: createLocalIdentity(sessionStore),
      workspaces: createMeshWebWorkspaces(workspacesStore),
      capabilities: LOCAL_PLATFORM_CAPABILITIES,
      cloudApi: null,
      sync: { mode: 'local' as const },
    };
    ensurePolling();
  }
  return cachedProvider;
}

export function useImplicitLocalWorkspace(): WorkspaceSummary | null {
  const state = useLocalPlatformWorkspacesState();
  if (state.status !== 'ready') return null;
  if (state.activeWorkspaceId) {
    const active = state.workspaces.find((w) => w.id === state.activeWorkspaceId);
    if (active) return active;
  }
  return state.workspaces[0] ?? null;
}

export function useLocalPlatformWorkspacesState(): WorkspacesState {
  if (isLocalAppPlatform()) {
    ensurePolling();
  }
  const store = isLocalAppPlatform() ? getLocalWorkspacesStore() : CLOUD_WORKSPACES_STORE;
  const raw = useStoreValue(store);
  return useMemo(() => {
    if (raw.status !== 'ready' || !raw.activeWorkspaceId) return raw;
    const idx = raw.workspaces.findIndex((w) => w.id === raw.activeWorkspaceId);
    if (idx <= 0) return raw;
    const active = raw.workspaces[idx]!;
    return {
      ...raw,
      workspaces: [active, ...raw.workspaces.slice(0, idx), ...raw.workspaces.slice(idx + 1)],
    };
  }, [raw]);
}

export function getLocalWorkspaceSlug(workspace: WorkspaceSummary): string {
  return workspace.slug ?? LOCAL_WORKSPACE_FALLBACK_SLUG;
}
