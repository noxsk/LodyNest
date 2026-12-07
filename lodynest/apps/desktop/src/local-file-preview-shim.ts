/**
 * Zero-upstream-edit wrapper around `Lody/apps/electron/src/main/services/local-file-preview.ts`.
 *
 * Upstream `readFileMachineId()` only inspects `credentials.json`, which does not exist in
 * Local Mode (`LODY_PLATFORM=local`). Without falling back to `<LODY_DATA_DIR>/machine-id`
 * (or `LODY_MACHINE_ID`), `machineRpc.previewFile`, `machineRpc.openHtmlPreview`, and
 * `machineRpc.isLocalFileMachine` all see `null` for the desktop machine identity and
 * reject local workspace file previews with `permission_denied`.
 */
import * as upstreamLocalFilePreview from '@lody-electron-upstream/main/services/local-file-preview';
import { readLocalFileMachineId } from './local-file-preview-policy.ts';

export const LocalFilePreviewRequestSchema = upstreamLocalFilePreview.LocalFilePreviewRequestSchema;
export type LocalFilePreviewRequest = upstreamLocalFilePreview.LocalFilePreviewRequest;
export const previewLocalFile = upstreamLocalFilePreview.previewLocalFile;

export async function readFileMachineId(credentialsPath: string): Promise<string | null> {
  return await readLocalFileMachineId(
    credentialsPath,
    upstreamLocalFilePreview.readFileMachineId
  );
}
