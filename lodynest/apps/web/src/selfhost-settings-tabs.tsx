import { useMemo } from 'react';
import { ArrowLeftRight, Network, Server } from 'lucide-react';
import {
  getActiveSettingsTabId as upstreamGetActiveSettingsTabId,
  getSettingsNavTabId,
  SETTINGS_DEFAULT_TAB,
  SETTINGS_NAV_SECTIONS,
  SETTINGS_TAB_CONFIGS as UPSTREAM_SETTINGS_TAB_CONFIGS,
  useVisibleSettingsTabs as upstreamUseVisibleSettingsTabs,
  type SettingsPath,
  type SettingsSectionId,
  type SettingsTabConfig,
  type SettingsTabId,
} from '@lody-upstream/components/settings/settings-tabs';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';
import {
  insertLodyNestSettingsTabs,
  LODYNEST_MESH_TAB_ID,
  LODYNEST_MIGRATION_TAB_ID,
  LODYNEST_SERVER_TAB_ID,
} from './selfhost-settings-tabs-policy';

ensureLodyNestI18nOverlay();

export {
  getSettingsNavTabId,
  SETTINGS_DEFAULT_TAB,
  SETTINGS_NAV_SECTIONS,
  type SettingsPath,
  type SettingsSectionId,
  type SettingsTabConfig,
  type SettingsTabId,
};

export const LODYNEST_MESH_TAB_CONFIG: SettingsTabConfig = {
  id: LODYNEST_MESH_TAB_ID as SettingsTabId,
  section: 'personal',
  labelKey: 'settings.tabs.meshNetwork',
  descriptionKey: 'settings.categories.meshNetwork.description',
  icon: Network,
  desktopOnly: true,
  path: '/$workspaceName/settings/about',
};

export const LODYNEST_SERVER_TAB_CONFIG: SettingsTabConfig = {
  id: LODYNEST_SERVER_TAB_ID as SettingsTabId,
  section: 'personal',
  labelKey: 'settings.tabs.serverManagement',
  descriptionKey: 'settings.categories.serverManagement.description',
  icon: Server,
  desktopOnly: true,
  path: '/$workspaceName/settings/about',
};

export const LODYNEST_MIGRATION_TAB_CONFIG: SettingsTabConfig = {
  id: LODYNEST_MIGRATION_TAB_ID as SettingsTabId,
  section: 'personal',
  labelKey: 'settings.tabs.dataMigration',
  descriptionKey: 'settings.categories.dataMigration.description',
  icon: ArrowLeftRight,
  desktopOnly: true,
  path: '/$workspaceName/settings/about',
};

const LODYNEST_EXTRA_TABS: readonly SettingsTabConfig[] = [
  LODYNEST_MESH_TAB_CONFIG,
  LODYNEST_SERVER_TAB_CONFIG,
  LODYNEST_MIGRATION_TAB_CONFIG,
];

export const SETTINGS_TAB_CONFIGS: SettingsTabConfig[] = insertLodyNestSettingsTabs(
  UPSTREAM_SETTINGS_TAB_CONFIGS,
  LODYNEST_EXTRA_TABS
);

export function useVisibleSettingsTabs(): SettingsTabConfig[] {
  ensureLodyNestI18nOverlay();
  const upstreamTabs = upstreamUseVisibleSettingsTabs();
  return useMemo(
    () => insertLodyNestSettingsTabs(upstreamTabs, LODYNEST_EXTRA_TABS),
    [upstreamTabs]
  );
}

export function getActiveSettingsTabId(pathname: string): SettingsTabId | null {
  if (pathname.endsWith('/settings/mesh') || pathname.endsWith('/settings/mesh/')) {
    return LODYNEST_MESH_TAB_ID as SettingsTabId;
  }
  if (pathname.endsWith('/settings/server') || pathname.endsWith('/settings/server/')) {
    return LODYNEST_SERVER_TAB_ID as SettingsTabId;
  }
  if (pathname.endsWith('/settings/migration') || pathname.endsWith('/settings/migration/')) {
    return LODYNEST_MIGRATION_TAB_ID as SettingsTabId;
  }
  return upstreamGetActiveSettingsTabId(pathname);
}
