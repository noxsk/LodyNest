import React, { useEffect } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { settingsActiveTabAtom, settingsDialogOpenAtom } from '@/atoms';
import type { SettingsTabId } from '@lody-upstream/components/settings/settings-tabs';
import {
  DesktopSettingsModal as UpstreamDesktopSettingsModal,
  SettingsModalNav,
  SettingsPaneTitle,
} from '@lody-upstream/components/settings/desktop-settings-modal';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';
import {
  LODYNEST_MESH_TAB_ID,
  LODYNEST_MIGRATION_TAB_ID,
  LODYNEST_OPEN_MESH_SETTINGS_EVENT,
  LODYNEST_OPEN_SERVER_SETTINGS_EVENT,
  LODYNEST_SERVER_TAB_ID,
} from './selfhost-settings-tabs-policy';

ensureLodyNestI18nOverlay();

export { SettingsModalNav, SettingsPaneTitle };

type LodyNestWindowGlobals = Window & {
  __LODYNEST_PENDING_SETTINGS_TAB__?: string | null;
};

/**
 * Zero-upstream-edit wrapper around `DesktopSettingsModal` that ensures
 * LodyNest i18n keys are registered before the sidebar renders and handles
 * deep-opening straight into Mesh Network or Server Management tabs from the
 * native desktop menus.
 */
export function DesktopSettingsModal() {
  ensureLodyNestI18nOverlay();
  const open = useAtomValue(settingsDialogOpenAtom);
  const setOpen = useSetAtom(settingsDialogOpenAtom);
  const setActiveTab = useSetAtom(settingsActiveTabAtom);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const win = window as LodyNestWindowGlobals;
    const pending = win.__LODYNEST_PENDING_SETTINGS_TAB__;
    if (
      pending === LODYNEST_MESH_TAB_ID ||
      pending === LODYNEST_SERVER_TAB_ID ||
      pending === LODYNEST_MIGRATION_TAB_ID
    ) {
      win.__LODYNEST_PENDING_SETTINGS_TAB__ = null;
      setActiveTab(pending as SettingsTabId);
      setOpen(true);
    }
  }, [open, setActiveTab, setOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const openMesh = (event: Event) => {
      event.preventDefault();
      (window as LodyNestWindowGlobals).__LODYNEST_PENDING_SETTINGS_TAB__ = null;
      setActiveTab(LODYNEST_MESH_TAB_ID as SettingsTabId);
      setOpen(true);
    };
    const openServer = (event: Event) => {
      event.preventDefault();
      (window as LodyNestWindowGlobals).__LODYNEST_PENDING_SETTINGS_TAB__ = null;
      setActiveTab(LODYNEST_SERVER_TAB_ID as SettingsTabId);
      setOpen(true);
    };
    window.addEventListener(LODYNEST_OPEN_MESH_SETTINGS_EVENT, openMesh);
    window.addEventListener(LODYNEST_OPEN_SERVER_SETTINGS_EVENT, openServer);
    return () => {
      window.removeEventListener(LODYNEST_OPEN_MESH_SETTINGS_EVENT, openMesh);
      window.removeEventListener(LODYNEST_OPEN_SERVER_SETTINGS_EVENT, openServer);
    };
  }, [setActiveTab, setOpen]);

  return <UpstreamDesktopSettingsModal />;
}
