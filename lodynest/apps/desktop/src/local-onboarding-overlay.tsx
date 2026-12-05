import { useEffect, type ComponentProps } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import type { WorkspaceId } from '@lody/shared';
import {
  currentWorkspaceIdAtom,
  currentWorkspaceSlugAtom,
  setWorkspaceContextAtom,
} from '@lody-upstream/atoms/workspace-context';
import { isLocalAppPlatform } from '@lody-upstream/lib/app-platform';
import {
  getLocalWorkspaceSlug,
  useImplicitLocalWorkspace,
} from '@lody-upstream/providers/local-platform-provider';
import {
  OnboardingOverlay as UpstreamOnboardingOverlay,
  resolveDesktopOnboardingPhase,
  resolveDesktopOnboardingSummaryAgent,
  type DesktopOnboardingCompletion,
} from '@lody-upstream/components/onboarding/onboarding-overlay';
import { resolveLocalOnboardingWorkspaceContext } from './local-onboarding-context.ts';

export {
  resolveDesktopOnboardingPhase,
  resolveDesktopOnboardingSummaryAgent,
  type DesktopOnboardingCompletion,
};

/**
 * Zero-upstream-edit Local Mode wrapper around `OnboardingOverlay`.
 *
 * Commits the CLI-provisioned implicit local workspace (`slug: 'local'`,
 * `workspaceId: lw_...`) into `workspaceContextAtom` as soon as it becomes
 * available during `/onboarding`, so `RuntimeProvider` attaches to the local
 * Loro data-plane socket immediately and `ProvidersScreen` / `ProjectsScreen`
 * detect the local machine without spinning forever.
 */
export function OnboardingOverlay(props: ComponentProps<typeof UpstreamOnboardingOverlay>) {
  const implicitLocalWorkspace = useImplicitLocalWorkspace();
  const currentSlug = useAtomValue(currentWorkspaceSlugAtom);
  const currentWorkspaceId = useAtomValue(currentWorkspaceIdAtom);
  const setWorkspaceContext = useSetAtom(setWorkspaceContextAtom);

  useEffect(() => {
    const next = resolveLocalOnboardingWorkspaceContext({
      isLocalPlatform: isLocalAppPlatform(),
      implicitWorkspace: implicitLocalWorkspace
        ? {
            id: implicitLocalWorkspace.id,
            slug: getLocalWorkspaceSlug(implicitLocalWorkspace),
          }
        : null,
      currentSlug,
      currentWorkspaceId,
    });
    if (!next) return;
    setWorkspaceContext({
      slug: next.slug,
      workspaceId: next.workspaceId as WorkspaceId,
    });
  }, [implicitLocalWorkspace, currentSlug, currentWorkspaceId, setWorkspaceContext]);

  return <UpstreamOnboardingOverlay {...props} />;
}
