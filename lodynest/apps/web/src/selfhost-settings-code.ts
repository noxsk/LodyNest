import type { SettingsTabId } from '@lody-upstream/components/settings/settings-tabs';
import {
  loadAboutSettingsComponent,
  loadAccountSettingsComponent,
  loadAgentRolesSetting,
  loadBillingSettingsComponent,
  loadGeneralSettingsComponent,
  loadHarness,
  loadIntegrationsSettingsComponent,
  loadKeyboardShortcutsSetting,
  loadMachineAgentSettings,
  loadMcpSetting,
  loadMemorySetting,
  loadPluginsSettings,
  loadProjectSettingsComponent,
  loadPromptShortcutsSetting,
  loadSettingsModal,
  loadShareManagementSetting,
  loadStatsSettingsComponent,
  loadWorkspaceDataSetting,
  loadWorkspaceSettings,
  preloadSettings as upstreamPreloadSettings,
  preloadSettingsPanel as upstreamPreloadSettingsPanel,
} from '@lody-upstream/components/settings/settings-code';
import {
  LODYNEST_MESH_TAB_ID,
  LODYNEST_MIGRATION_TAB_ID,
  LODYNEST_SERVER_TAB_ID,
} from './selfhost-settings-tabs-policy';

export {
  loadAboutSettingsComponent,
  loadAccountSettingsComponent,
  loadAgentRolesSetting,
  loadBillingSettingsComponent,
  loadGeneralSettingsComponent,
  loadHarness,
  loadIntegrationsSettingsComponent,
  loadKeyboardShortcutsSetting,
  loadMachineAgentSettings,
  loadMcpSetting,
  loadMemorySetting,
  loadPluginsSettings,
  loadProjectSettingsComponent,
  loadPromptShortcutsSetting,
  loadSettingsModal,
  loadShareManagementSetting,
  loadStatsSettingsComponent,
  loadWorkspaceDataSetting,
  loadWorkspaceSettings,
};

export function loadLodyNestServerSettingsComponent() {
  return import('./selfhost-server-setting').then((module) => ({
    default: module.LodyNestServerSettingsComponent,
  }));
}

export function loadLodyNestMeshSettingsComponent() {
  return import('./selfhost-mesh-setting').then((module) => ({
    default: module.LodyNestMeshSettingsComponent,
  }));
}

export function loadLodyNestMigrationSettingsComponent() {
  return import('./selfhost-migration-setting').then((module) => ({
    default: module.LodyNestMigrationSettingsComponent,
  }));
}

export function preloadSettingsPanel(tab: SettingsTabId) {
  if ((tab as string) === LODYNEST_SERVER_TAB_ID) {
    return loadLodyNestServerSettingsComponent();
  }
  if ((tab as string) === LODYNEST_MESH_TAB_ID) {
    return loadLodyNestMeshSettingsComponent();
  }
  if ((tab as string) === LODYNEST_MIGRATION_TAB_ID) {
    return loadLodyNestMigrationSettingsComponent();
  }
  return upstreamPreloadSettingsPanel(tab);
}

export async function preloadSettings(tab: SettingsTabId, mobile = false) {
  if ((tab as string) === LODYNEST_SERVER_TAB_ID) {
    await Promise.all([
      ...(mobile ? [] : [loadSettingsModal()]),
      loadLodyNestServerSettingsComponent(),
    ]);
    return;
  }
  if ((tab as string) === LODYNEST_MESH_TAB_ID) {
    await Promise.all([
      ...(mobile ? [] : [loadSettingsModal()]),
      loadLodyNestMeshSettingsComponent(),
    ]);
    return;
  }
  if ((tab as string) === LODYNEST_MIGRATION_TAB_ID) {
    await Promise.all([
      ...(mobile ? [] : [loadSettingsModal()]),
      loadLodyNestMigrationSettingsComponent(),
    ]);
    return;
  }
  await upstreamPreloadSettings(tab, mobile);
}
