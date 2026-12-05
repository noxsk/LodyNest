export const LODYNEST_LOCAL_BRAND_NAME = 'LodyNest';

/**
 * Normalizes the sidebar's bottom-left local nameplate from upstream's implicit
 * `"Lody"` workspace label to `"LodyNest"` while leaving multi-workspace Cloud
 * team names (e.g. `"Team Alpha"`) untouched.
 */
export function resolveLodyNestWorkspaceBrandName(input: {
  workspaceName: string;
  workspaceSwitcherEnabled?: boolean;
}): string {
  if (input.workspaceSwitcherEnabled !== false) {
    return input.workspaceName;
  }
  const trimmed = input.workspaceName.trim();
  if (!trimmed || trimmed === 'Lody' || trimmed.toLowerCase() === 'local') {
    return LODYNEST_LOCAL_BRAND_NAME;
  }
  return input.workspaceName;
}
