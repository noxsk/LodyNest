/**
 * Pure, dependency-free policy & build-time fusion helpers for inserting the
 * standalone LodyNest "Server Management" and "Data Migration" tabs into
 * upstream Lody's Settings modal without modifying a single upstream file.
 */
export const LODYNEST_SERVER_TAB_ID = 'lodynest-server' as const;

export const LODYNEST_MESH_TAB_ID = 'lodynest-mesh' as const;

export const LODYNEST_MIGRATION_TAB_ID = 'lodynest-migration' as const;

export const LODYNEST_OPEN_MESH_SETTINGS_EVENT = 'lodynest:open-mesh-settings' as const;

export const LODYNEST_OPEN_SERVER_SETTINGS_EVENT = 'lodynest:open-server-settings' as const;

/**
 * Inserts one or more standalone LodyNest Settings tabs immediately below
 * `preferences` inside the top Settings navigation group (without duplicating
 * tabs already present).
 */
export function insertLodyNestSettingsTabs<T extends { id: string }>(
  tabs: readonly T[],
  extraTabs: readonly T[]
): T[] {
  const existingIds = new Set(tabs.map((tab) => tab.id));
  const toInsert = extraTabs.filter((tab) => !existingIds.has(tab.id));
  if (toInsert.length === 0) {
    return [...tabs];
  }
  const result = [...tabs];
  const preferencesIndex = result.findIndex((tab) => tab.id === 'preferences');
  if (preferencesIndex >= 0) {
    result.splice(preferencesIndex + 1, 0, ...toInsert);
  } else {
    result.unshift(...toInsert);
  }
  return result;
}

/**
 * Backward-compatible single-tab helper preserved for existing tests & callers.
 */
export function insertLodyNestServerTab<T extends { id: string }>(
  tabs: readonly T[],
  serverTab: T
): T[] {
  return insertLodyNestSettingsTabs(tabs, [serverTab]);
}

/**
 * Guarded Vite `transform` helper applied strictly to upstream
 * `packages/components/src/components/settings/desktop-settings-modal.tsx`.
 *
 * Keeps React's Rules of Hooks intact by inserting the branches right before
 * `switch (tabId) {` inside `SettingsTabContent` (after `useAtom`), and fails
 * fast at build time if upstream ever refactors those anchors.
 */
export function transformUpstreamDesktopSettingsModal(
  code: string,
  serverSettingImportPath?: string | null,
  migrationSettingImportPath?: string | null,
  meshSettingImportPath?: string | null
): string {
  const normalizedCode = code.replaceAll('\r\n', '\n');
  if (
    (!serverSettingImportPath || normalizedCode.includes('LodyNestServerSettingsComponent')) &&
    (!migrationSettingImportPath || normalizedCode.includes('LodyNestMigrationSettingsComponent')) &&
    (!meshSettingImportPath || normalizedCode.includes('LodyNestMeshSettingsComponent'))
  ) {
    return normalizedCode;
  }

  const fnAnchor = 'function SettingsTabContent(';
  const fnIndex = normalizedCode.indexOf(fnAnchor);
  if (fnIndex === -1) {
    throw new Error(
      `[lodynest] Upstream desktop-settings-modal.tsx no longer contains "${fnAnchor}"; update LodyNest settings fusion.`
    );
  }

  const switchAnchor = 'switch (tabId) {';
  const switchIndex = normalizedCode.indexOf(switchAnchor, fnIndex);
  if (switchIndex === -1) {
    throw new Error(
      `[lodynest] Upstream desktop-settings-modal.tsx no longer contains "${switchAnchor}" inside SettingsTabContent; update LodyNest settings fusion.`
    );
  }

  const imports: string[] = [];
  const branches: string[] = [];

  if (serverSettingImportPath && !normalizedCode.includes('LodyNestServerSettingsComponent')) {
    const normalizedServer = serverSettingImportPath.replaceAll('\\', '/');
    imports.push(
      `import { LodyNestServerSettingsComponent } from ${JSON.stringify(normalizedServer)};\n`
    );
    branches.push(
      `if ((tabId as string) === ${JSON.stringify(LODYNEST_SERVER_TAB_ID)}) return <LodyNestServerSettingsComponent />;\n  `
    );
  }

  if (meshSettingImportPath && !normalizedCode.includes('LodyNestMeshSettingsComponent')) {
    const normalizedMesh = meshSettingImportPath.replaceAll('\\', '/');
    imports.push(
      `import { LodyNestMeshSettingsComponent } from ${JSON.stringify(normalizedMesh)};\n`
    );
    branches.push(
      `if ((tabId as string) === ${JSON.stringify(LODYNEST_MESH_TAB_ID)}) return <LodyNestMeshSettingsComponent />;\n  `
    );
  }

  if (migrationSettingImportPath && !normalizedCode.includes('LodyNestMigrationSettingsComponent')) {
    const normalizedMigration = migrationSettingImportPath.replaceAll('\\', '/');
    imports.push(
      `import { LodyNestMigrationSettingsComponent } from ${JSON.stringify(normalizedMigration)};\n`
    );
    branches.push(
      `if ((tabId as string) === ${JSON.stringify(LODYNEST_MIGRATION_TAB_ID)}) return <LodyNestMigrationSettingsComponent />;\n  `
    );
  }

  return (
    imports.join('') +
    normalizedCode.slice(0, switchIndex) +
    branches.join('') +
    normalizedCode.slice(switchIndex)
  );
}
