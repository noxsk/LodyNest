import React, { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtomValue } from 'jotai';
import { FolderOpen } from 'lucide-react';
import * as stylex from '@stylexjs/stylex';
import { Button } from '@lody/ui/button';
import { Spinner } from '@/ui/spinner';
import { toast } from '@/lib/toast';
import { getIpcServices } from '@/lib/electron-ipc-client';
import { localMachineIdAtom } from '@/atoms/local-probe';
import {
  isSameBrowsePath,
  type RemoteDirectoryOps,
  type RemoteDirectoryPickerArgs,
  type RemoteDirectoryPickerController,
} from '@/components/local-projects/use-remote-directory-picker';
import { getDesktopBridge } from './desktop-bridge';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';
import { canUseNativeSystemFolderPicker } from './selfhost-native-folder-picker-policy';

ensureLodyNestI18nOverlay();

const styles = stylex.create({
  button: {
    flexShrink: 0,
    whiteSpace: 'nowrap',
  },
  icon: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
  },
});

export interface LodyNestNativeFolderPickerActionProps {
  controller: RemoteDirectoryPickerController;
  ops: RemoteDirectoryOps;
  selectionOnly?: boolean;
  onAdded: RemoteDirectoryPickerArgs['onAdded'];
  onLocateRegistered?: RemoteDirectoryPickerArgs['onLocateRegistered'];
}

/**
 * Additional entry button inside `AddLocalProjectDialog`'s browse step that
 * opens the host OS native folder picker (macOS Finder / Windows Explorer /
 * Linux XDG portal) and feeds the chosen folder straight through Lody's
 * standard `ops.addProject` validation & selection pipeline.
 */
export function LodyNestNativeFolderPickerAction({
  controller,
  ops,
  selectionOnly,
  onAdded,
  onLocateRegistered,
}: LodyNestNativeFolderPickerActionProps) {
  ensureLodyNestI18nOverlay();
  const { t } = useTranslation();
  const localMachineId = useAtomValue(localMachineIdAtom);
  const [picking, setPicking] = useState(false);
  const inFlightRef = useRef(false);

  const desktopBridge = getDesktopBridge();
  const legacySelectDirectory = getIpcServices()?.localProjects?.selectDirectory;
  const hasNativePicker = Boolean(desktopBridge?.pickDirectory || legacySelectDirectory);
  const isLocalPlatform = import.meta.env.VITE_LODY_PLATFORM === 'local';
  const selectedMachine = controller.selectedMachine;

  const eligible = canUseNativeSystemFolderPicker({
    hasNativePicker,
    isLocalPlatform,
    localMachineId,
    selectedMachineId: selectedMachine?.id ?? null,
    selectedMachineOnline: selectedMachine?.online === true,
    selectedMachineCanAdd: selectedMachine?.canAddProjects === true,
  });

  const handleOpenSystemPicker = useCallback(async () => {
    if (!eligible || !selectedMachine || inFlightRef.current) return;
    inFlightRef.current = true;
    setPicking(true);
    try {
      let pickedPath: string | null = null;
      const dialogTitle = selectionOnly
        ? t('settings.projectGroups.selectFolders', 'Select folder')
        : t('localProjects.add.title', 'Add a folder');

      if (desktopBridge?.pickDirectory) {
        const result = await desktopBridge.pickDirectory({
          defaultPath: controller.current?.path,
          title: dialogTitle,
        });
        if (result.canceled) return;
        pickedPath = result.path;
      } else if (legacySelectDirectory) {
        const services = getIpcServices();
        const selection = await services!.localProjects.selectDirectory();
        if (!selection) return;
        if ('error' in selection) {
          toast.error(selection.error);
          return;
        }
        pickedPath = selection.rootPath;
      }

      if (!pickedPath) return;

      // Preserve upstream's safety guard when the user selects their entire home directory.
      if (
        controller.roots &&
        isSameBrowsePath(pickedPath, controller.roots.homeDir, controller.sep)
      ) {
        controller.navigate(pickedPath);
        toast.info(
          t(
            'localProjects.add.systemPickerHomeNotice',
            'Home folder selected — confirm below if you really want to use it.'
          )
        );
        return;
      }

      const res = await ops.addProject(selectedMachine.id, { rootPath: pickedPath });
      if (!res.ok) {
        toast.error(res.message);
        controller.navigate(pickedPath);
        return;
      }
      if (res.value.status === 'existing') {
        onLocateRegistered?.(selectedMachine.id, res.value.localProjectId);
        controller.close();
        return;
      }
      onAdded({
        machineId: selectedMachine.id,
        localProjectId: res.value.localProjectId,
        name: res.value.name,
        rootPath: res.value.rootPath,
      });
      controller.close();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t('localProjects.add.systemPickerFailed', 'Could not open the system folder picker.')
      );
    } finally {
      inFlightRef.current = false;
      setPicking(false);
    }
  }, [
    eligible,
    selectedMachine,
    selectionOnly,
    t,
    desktopBridge,
    legacySelectDirectory,
    controller,
    ops,
    onLocateRegistered,
    onAdded,
  ]);

  if (!eligible) return null;

  const busy = picking || controller.adding || controller.creating;
  const disabled = busy || controller.editingPath || controller.newFolderOpen;

  return (
    <Button
      type="button"
      variant="secondary"
      size="small"
      data-lodynest-native-folder-picker="true"
      title={t('localProjects.add.systemPickerHint', 'Open the operating system folder picker')}
      disabled={disabled}
      onClick={() => void handleOpenSystemPicker()}
      {...stylex.props(styles.button)}
    >
      {picking ? (
        <Spinner {...stylex.props(styles.icon)} />
      ) : (
        <FolderOpen {...stylex.props(styles.icon)} aria-hidden="true" />
      )}
      {t('localProjects.add.systemPicker', 'System picker')}
    </Button>
  );
}
