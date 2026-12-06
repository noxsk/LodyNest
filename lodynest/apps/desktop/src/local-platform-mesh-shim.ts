/**
 * Desktop renderer shim aliased over `packages/components/src/providers/local-platform-provider.ts`.
 *
 * Starts in Local Mode using the local CLI workspace (`lw_*`) and merges remote
 * Mesh workspaces exposed by `window.__LODYNEST_DESKTOP__` without switching
 * profiles or reloading the window.
 */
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
import { getIpcServices } from '@/lib/electron-ipc-client';
import { getDesktopBridge } from '../../web/src/desktop-bridge';
import {
  mergeLocalAndMeshWorkspaces,
  resolveNextActiveWorkspaceId,
  type MeshRemoteWorkspaceInput,
} from './local-platform-mesh-policy';

export const LOCAL_WORKSPACE_FALLBACK_SLUG = 'local';

const IMPLICIT_WORKSPACE_POLL_INTERVAL_MS = 500;

let cachedProvider: PlatformProvider | null = null;
let cachedSessionStore: MutableStore<PlatformSessionState> | null = null;
let cachedWorkspacesStore: MutableStore<WorkspacesState> | null = null;
let localImplicitWorkspace: WorkspaceSummary | null = null;
let latestMeshWorkspaces: MeshRemoteWorkspaceInput[] = [];
let snapshotPollingStarted = false;
let retrySnapshot: (() => void) | undefined;

const CLOUD_WORKSPACES_STORE: ReadonlyStore<WorkspacesState> = createStaticStore({
  status: 'loading',
} as WorkspacesState);

function publishMergedWorkspaces(workspacesStore: MutableStore<WorkspacesState>): void {
  if (!localImplicitWorkspace) return;
  const current = workspacesStore.get();
  const currentActiveId = current.status === 'ready' ? current.activeWorkspaceId : null;
  const { workspaces } = mergeLocalAndMeshWorkspaces({
    localWorkspace: localImplicitWorkspace,
    meshWorkspaces: latestMeshWorkspaces,
  });
  const activeWorkspaceId = resolveNextActiveWorkspaceId({
    currentActiveId,
    workspaces,
  });
  workspacesStore.set({
    status: 'ready',
    workspaces,
    activeWorkspaceId,
  });
}

function attachMeshWorkspaceSubscription(workspacesStore: MutableStore<WorkspacesState>): void {
  const bridge = getDesktopBridge();
  if (!bridge?.getMeshState) return;

  const applyMeshSnap = (snap: { running?: boolean; workspaces?: MeshRemoteWorkspaceInput[] } | null) => {
    latestMeshWorkspaces = snap?.running && Array.isArray(snap.workspaces) ? snap.workspaces : [];
    publishMergedWorkspaces(workspacesStore);
  };

  void bridge
    .getMeshState()
    .then((snap) => applyMeshSnap(snap))
    .catch(() => {
      // Mesh inactive
    });

  bridge.onMeshStateChange?.((snap) => {
    applyMeshSnap(snap);
  });
}

function startLocalPlatformSnapshotPolling(
  sessionStore: MutableStore<PlatformSessionState>,
  workspacesStore: MutableStore<WorkspacesState>
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 1_000;
  let inFlight = false;
  let settled = false;

  attachMeshWorkspaceSubscription(workspacesStore);

  const poll = async (): Promise<void> => {
    if (inFlight || settled) return;
    clearTimeout(timer);
    inFlight = true;
    let delay = IMPLICIT_WORKSPACE_POLL_INTERVAL_MS;
    try {
      const snapshot = await getIpcServices()?.localPlatform.getSnapshot();
      if (!snapshot) return;
      const workspace = snapshot.workspace;
      localImplicitWorkspace = {
        id: workspace.workspaceId,
        name: workspace.name,
        slug: workspace.slug,
        role: workspace.role,
      };
      sessionStore.set({
        status: 'authenticated',
        user: { id: snapshot.userId, name: 'Local' },
      });
      publishMergedWorkspaces(workspacesStore);
      settled = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      workspacesStore.set({ status: 'error', message });
      delay = retryDelay;
      retryDelay = Math.min(retryDelay * 2, 30_000);
      console.error('local-mesh-platform: bootstrap snapshot failed', error);
    } finally {
      inFlight = false;
      if (!settled) timer = setTimeout(() => void poll(), delay);
    }
  };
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

function ensureLocalPlatformSnapshotPolling(): void {
  if (snapshotPollingStarted) return;
  snapshotPollingStarted = true;
  const sessionStore = getLocalSessionStore();
  const workspacesStore = getLocalWorkspacesStore();
  retrySnapshot = startLocalPlatformSnapshotPolling(sessionStore, workspacesStore);
}

export function retryLocalPlatformSnapshot(): void {
  if (isLocalAppPlatform()) retrySnapshot?.();
}

function createMeshAwareWorkspaces(state: MutableStore<WorkspacesState>): PlatformWorkspaces {
  return {
    state,
    setActive: (workspaceId) => {
      const current = state.get();
      if (current.status !== 'ready') {
        return Promise.reject(new Error('Workspaces are not ready yet'));
      }
      if (!current.workspaces.some((w) => w.id === workspaceId)) {
        return Promise.reject(new Error(`Workspace ${workspaceId} not found in local/Mesh catalog`));
      }
      if (current.activeWorkspaceId !== workspaceId) {
        state.set({
          ...current,
          activeWorkspaceId: workspaceId,
        });
      }
      return Promise.resolve();
    },
  };
}

export function getLocalPlatformProvider(): PlatformProvider {
  if (!cachedProvider) {
    const sessionStore = getLocalSessionStore();
    const workspacesStore = getLocalWorkspacesStore();
    const provider: PlatformProvider = {
      kind: 'local',
      identity: createLocalIdentity(sessionStore),
      workspaces: createMeshAwareWorkspaces(workspacesStore),
      capabilities: LOCAL_PLATFORM_CAPABILITIES,
      cloudApi: null,
      // Keep upstream runtime strictly in Local Mode while `cloudApi` is null so
      // upstream `runtime-provider.tsx` never attempts to connect to a Convex cloud plane.
      sync: { mode: 'local' as const },
    };
    cachedProvider = provider;
    ensureLocalPlatformSnapshotPolling();
    return provider;
  }
  return cachedProvider;
}

export function useImplicitLocalWorkspace(): WorkspaceSummary | null {
  const state = useLocalPlatformWorkspacesState();
  return state.status === 'ready' ? (state.workspaces[0] ?? null) : null;
}

export function useLocalPlatformWorkspacesState(): WorkspacesState {
  if (isLocalAppPlatform()) {
    ensureLocalPlatformSnapshotPolling();
  }
  const store = isLocalAppPlatform() ? getLocalWorkspacesStore() : CLOUD_WORKSPACES_STORE;
  return useStoreValue(store);
}

export function getLocalWorkspaceSlug(workspace: WorkspaceSummary): string {
  return workspace.slug ?? LOCAL_WORKSPACE_FALLBACK_SLUG;
}
