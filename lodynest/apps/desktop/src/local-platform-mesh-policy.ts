/**
 * Merges remote Mesh workspaces (own devices and shared team sessions) with the
 * local `lw_*` workspace in the desktop `PlatformProvider`.
 *
 * When no remote Mesh workspaces are present, `syncMode` stays `'local'`. When
 * remote workspaces are available, `syncMode` switches to `'dual'` so local
 * rooms continue using the local CLI IPC while remote rooms route over Mesh.
 */
export interface MeshWorkspaceSummaryLike {
  id: string;
  name: string;
  slug: string | null;
  role: string;
}

export interface MeshRemoteWorkspaceInput {
  id: string;
  name: string;
  slug: string;
  role: string;
  originKind: 'local' | 'own-remote' | 'shared-with-me';
}

export function mergeLocalAndMeshWorkspaces(input: {
  localWorkspace: MeshWorkspaceSummaryLike | null;
  meshWorkspaces: readonly MeshRemoteWorkspaceInput[];
}): {
  workspaces: MeshWorkspaceSummaryLike[];
  syncMode: 'local' | 'dual';
} {
  const result: MeshWorkspaceSummaryLike[] = [];
  const seenIds = new Set<string>();

  if (input.localWorkspace) {
    result.push(input.localWorkspace);
    seenIds.add(input.localWorkspace.id);
  }

  let hasRemote = false;
  for (const mw of input.meshWorkspaces) {
    if (mw.originKind === 'local') continue;
    if (seenIds.has(mw.id)) continue;
    seenIds.add(mw.id);
    hasRemote = true;
    result.push({
      id: mw.id,
      name: mw.name,
      slug: mw.slug || mw.id,
      role: mw.role || 'member',
    });
  }

  return {
    workspaces: result,
    syncMode: hasRemote ? 'dual' : 'local',
  };
}

export function resolveNextActiveWorkspaceId(input: {
  currentActiveId: string | null;
  workspaces: readonly MeshWorkspaceSummaryLike[];
}): string | null {
  if (
    input.currentActiveId &&
    input.workspaces.some((w) => w.id === input.currentActiveId)
  ) {
    return input.currentActiveId;
  }
  return input.workspaces[0]?.id ?? null;
}
