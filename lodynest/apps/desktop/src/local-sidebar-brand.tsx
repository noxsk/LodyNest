import { memo, useMemo } from 'react';
import {
  DEFAULT_DESKTOP_SIDEBAR_WIDTH,
  getLoroSidebarFooterClassName,
  LoroSidebar as UpstreamLoroSidebar,
  MAX_DESKTOP_SIDEBAR_WIDTH,
  MIN_DESKTOP_SIDEBAR_WIDTH,
  NavButton,
  type LoroSidebarChatItem,
  type LoroSidebarChatScope,
  type LoroSidebarLabels,
  type LoroSidebarNavKey,
  type LoroSidebarOrganizeMode,
  type LoroSidebarProps,
  type LoroSidebarRepoItem,
  type LoroSidebarRepoItemDelta,
  type LoroSidebarRepoSection,
  type LoroSidebarWorkspace,
} from '@lody-upstream/components/loro-sidebar';
import lodyNestLogo from '../../../assets/icons/icon.png';
import { resolveLodyNestWorkspaceBrandName } from './local-sidebar-brand-policy.ts';

export {
  DEFAULT_DESKTOP_SIDEBAR_WIDTH,
  getLoroSidebarFooterClassName,
  MAX_DESKTOP_SIDEBAR_WIDTH,
  MIN_DESKTOP_SIDEBAR_WIDTH,
  NavButton,
  type LoroSidebarChatItem,
  type LoroSidebarChatScope,
  type LoroSidebarLabels,
  type LoroSidebarNavKey,
  type LoroSidebarOrganizeMode,
  type LoroSidebarProps,
  type LoroSidebarRepoItem,
  type LoroSidebarRepoItemDelta,
  type LoroSidebarRepoSection,
  type LoroSidebarWorkspace,
};

/**
 * Zero-upstream-edit wrapper around `LoroSidebar` that rebrands the Local Mode
 * static bottom-left nameplate from `"Lody"` to `"LodyNest"` and applies the
 * starry LodyNest icon tile (including for existing installations whose on-disk
 * workspace catalog still stores `"Lody"`).
 */
export const LoroSidebar = memo(function LoroSidebar(props: LoroSidebarProps) {
  const brandedWorkspaceName = resolveLodyNestWorkspaceBrandName({
    workspaceName: props.workspaceName,
    workspaceSwitcherEnabled: props.workspaceSwitcherEnabled,
  });

  const brandedWorkspaces = useMemo(() => {
    if (props.workspaceSwitcherEnabled !== false) return props.workspaces;
    let changed = false;
    const mapped = props.workspaces.map((ws) => {
      const nextName = resolveLodyNestWorkspaceBrandName({
        workspaceName: ws.name,
        workspaceSwitcherEnabled: false,
      });
      const nextLogo = nextName === 'LodyNest' ? lodyNestLogo : ws.logo;
      if (nextName === ws.name && nextLogo === ws.logo) return ws;
      changed = true;
      return { ...ws, name: nextName, logo: nextLogo };
    });
    return changed ? mapped : props.workspaces;
  }, [props.workspaces, props.workspaceSwitcherEnabled]);

  return (
    <UpstreamLoroSidebar
      {...props}
      workspaceName={brandedWorkspaceName}
      workspaces={brandedWorkspaces}
    />
  );
});

LoroSidebar.displayName = 'LoroSidebar';
