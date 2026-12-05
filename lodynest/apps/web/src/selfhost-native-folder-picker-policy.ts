/**
 * Pure policy & zero-upstream Vite source transform for injecting LodyNest's
 * native OS directory picker entry point into upstream `AddLocalProjectDialog`
 * (`packages/components/src/components/local-projects/add-local-project-dialog.tsx`).
 *
 * Kept pure (zero Vite/React imports) so Node unit tests can validate both the
 * eligibility predicate and the exact transform against the real upstream file.
 */

export interface NativeSystemFolderPickerEligibility {
  /** True when Electron's native directory dialog IPC is available in this runtime. */
  hasNativePicker: boolean;
  /** True when running in Local Mode (`VITE_LODY_PLATFORM === 'local'`). */
  isLocalPlatform: boolean;
  /** Local machine ID detected on this desktop host (null when no local daemon is running). */
  localMachineId: string | null;
  /** Currently selected machine ID inside the directory browser. */
  selectedMachineId: string | null;
  /** Whether the selected machine is currently online. */
  selectedMachineOnline: boolean;
  /** Whether the current user has permission to add projects on the selected machine. */
  selectedMachineCanAdd: boolean;
}

/**
 * Only offer the host OS's native Finder/Explorer folder picker when:
 * 1. Running inside Electron with native dialog IPC available, AND
 * 2. The target machine is online & writable, AND
 * 3. The target machine IS this local computer (either Local Mode or matching
 *    `localMachineId`), so local filesystem paths are never submitted to a
 *    remote Linux/SSH machine.
 */
export function canUseNativeSystemFolderPicker(
  input: NativeSystemFolderPickerEligibility
): boolean {
  if (!input.hasNativePicker) return false;
  if (!input.selectedMachineId) return false;
  if (!input.selectedMachineOnline || !input.selectedMachineCanAdd) return false;
  if (input.isLocalPlatform) return true;
  return input.localMachineId !== null && input.selectedMachineId === input.localMachineId;
}

const IMPORT_MARKER = 'LodyNestNativeFolderPickerAction';
const BROWSE_STEP_PROP_ANCHOR = 'newFolderAction={<RemoteDirectoryNewFolderAction controller={c} />}';
const BROWSE_STEP_PARAMS_ANCHOR = '  newFolderAction,\n  newFolderControl,';
const BROWSE_STEP_TYPES_ANCHOR = '  newFolderAction: ReactNode;\n  newFolderControl: ReactNode;';
const FILTER_COMMENT_ANCHOR =
  "{/* Filter: narrows the current folder's subfolders by name. */}";
const LIST_COMMENT_ANCHOR = '{/* List */}';

/**
 * Surgically injects LodyNest's `nativePickerAction` slot into upstream
 * `add-local-project-dialog.tsx` without touching a single upstream source file.
 * Fails loudly if upstream refactors any of the structural anchors.
 */
export function transformUpstreamAddLocalProjectDialog(
  code: string,
  actionModulePath: string
): string {
  const normalizedCode = code.replaceAll('\r\n', '\n');
  if (normalizedCode.includes(IMPORT_MARKER)) {
    return normalizedCode;
  }

  for (const [label, anchor] of [
    ['BrowseStep newFolderAction prop', BROWSE_STEP_PROP_ANCHOR],
    ['BrowseStep parameter destructure', BROWSE_STEP_PARAMS_ANCHOR],
    ['BrowseStep parameter types', BROWSE_STEP_TYPES_ANCHOR],
    ['BrowseStep filter comment', FILTER_COMMENT_ANCHOR],
    ['BrowseStep list comment', LIST_COMMENT_ANCHOR],
  ] as const) {
    if (!normalizedCode.includes(anchor)) {
      throw new Error(
        `[lodynest] Unable to inject native folder picker into upstream add-local-project-dialog.tsx: missing anchor (${label}).`
      );
    }
  }

  const normalizedImportPath = actionModulePath.replaceAll('\\', '/');
  let next = `import { ${IMPORT_MARKER} } from ${JSON.stringify(normalizedImportPath)};\n${normalizedCode}`;

  next = next.replace(
    BROWSE_STEP_PROP_ANCHOR,
    `${BROWSE_STEP_PROP_ANCHOR}\n          nativePickerAction={\n            <${IMPORT_MARKER}\n              controller={c}\n              ops={props.ops}\n              selectionOnly={props.selectionOnly}\n              onAdded={props.onAdded}\n              onLocateRegistered={props.onLocateRegistered}\n            />\n          }`
  );

  next = next.replace(
    BROWSE_STEP_PARAMS_ANCHOR,
    `  newFolderAction,\n  nativePickerAction,\n  newFolderControl,`
  );

  next = next.replace(
    BROWSE_STEP_TYPES_ANCHOR,
    `  newFolderAction: ReactNode;\n  nativePickerAction?: ReactNode;\n  newFolderControl: ReactNode;`
  );

  const filterStart = next.indexOf(FILTER_COMMENT_ANCHOR);
  const listStart = next.indexOf(LIST_COMMENT_ANCHOR, filterStart);
  if (filterStart < 0 || listStart < 0 || listStart <= filterStart) {
    throw new Error(
      '[lodynest] Unable to locate BrowseStep filter input range in upstream add-local-project-dialog.tsx.'
    );
  }

  const afterComment = filterStart + FILTER_COMMENT_ANCHOR.length;
  const filterBody = next.slice(afterComment, listStart).trim();
  const wrappedFilter =
    `\n      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>\n` +
    `        <div style={{ flex: '1 1 0%', minWidth: 0 }}>\n` +
    `          ${filterBody}\n` +
    `        </div>\n` +
    `        {nativePickerAction}\n` +
    `      </div>\n\n      `;

  next = next.slice(0, afterComment) + wrappedFilter + next.slice(listStart);
  return next;
}
