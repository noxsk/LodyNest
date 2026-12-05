export interface LocalOnboardingWorkspaceInput {
  isLocalPlatform: boolean;
  implicitWorkspace: { id: string; slug?: string | null } | null;
  currentSlug: string | null;
  currentWorkspaceId: string | null;
}

export interface LocalOnboardingWorkspaceCommit {
  slug: string;
  workspaceId: string;
}

/**
 * In Local Mode (`VITE_LODY_PLATFORM=local`), desktop onboarding skips the
 * Cloud `WorkspaceScreen` and jumps straight from the welcome ceremony to
 * `ProvidersScreen`. Because `RuntimeProvider` only falls back to the implicit
 * local workspace in hidden warm windows, the main onboarding window never sets
 * `workspaceContextAtom`, leaving `RuntimeProvider` stuck in
 * `clear runtime due to missing workspaceSlug` and `ProvidersScreen` spinning
 * indefinitely on "Waiting for the local agent to connect…".
 *
 * Returns the `{ slug, workspaceId }` tuple to commit once the CLI has
 * provisioned the implicit local workspace, or `null` when no update is needed.
 */
export function resolveLocalOnboardingWorkspaceContext(
  input: LocalOnboardingWorkspaceInput
): LocalOnboardingWorkspaceCommit | null {
  if (!input.isLocalPlatform || !input.implicitWorkspace) {
    return null;
  }
  const workspaceId = input.implicitWorkspace.id.trim();
  if (!workspaceId) {
    return null;
  }
  const slug = input.implicitWorkspace.slug?.trim() || 'local';
  if (input.currentSlug === slug && input.currentWorkspaceId === workspaceId) {
    return null;
  }
  return { slug, workspaceId };
}
