/**
 * Pure, dependency-free Local Mode machine identity fallback helpers for
 * upstream Electron main-process modules without modifying any upstream file.
 *
 * In Local Mode (`LODY_PLATFORM=local`), Lody never creates `credentials.json`
 * (cloud auth only); instead, the persistent disk machine identity lives in
 * `<LODY_DATA_DIR>/machine-id` (or explicit `LODY_MACHINE_ID`), matching CLI's
 * `readExistingMachineId()` resolution order:
 *   1. `LODY_MACHINE_ID` env override (if valid)
 *   2. `<dataDir>/credentials.json` (`machine.machineId`)
 *   3. `<dataDir>/machine-id`
 */
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const MACHINE_ID_FILE_NAME = 'machine-id';
const MACHINE_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const MAX_MACHINE_ID_LENGTH = 128;

export function parseValidMachineId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_MACHINE_ID_LENGTH || !MACHINE_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function getSiblingMachineIdPath(credentialsPath: string): string {
  return path.join(path.dirname(credentialsPath), MACHINE_ID_FILE_NAME);
}

/**
 * Async machine-ID resolver used by `local-file-preview-shim.ts` for
 * `machineRpc.previewFile`, `machineRpc.openHtmlPreview`, and
 * `machineRpc.isLocalFileMachine`.
 *
 * Preserves upstream fail-closed behavior for unreadable/corrupt
 * `credentials.json` while falling back to `LODY_MACHINE_ID` and sibling
 * `machine-id` when `credentials.json` is absent or lacks `machine.machineId`.
 */
export async function readLocalFileMachineId(
  credentialsPath: string,
  readCredentialsMachineId: (filePath: string) => Promise<string | null>,
  options?: { env?: NodeJS.ProcessEnv }
): Promise<string | null> {
  const env = options?.env ?? process.env;
  const envMachineId = parseValidMachineId(env.LODY_MACHINE_ID);
  if (envMachineId) {
    return envMachineId;
  }

  const fromCredentials = await readCredentialsMachineId(credentialsPath);
  if (fromCredentials) {
    return fromCredentials;
  }

  try {
    const raw = await readFile(getSiblingMachineIdPath(credentialsPath), 'utf8');
    return parseValidMachineId(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

/**
 * Sync, best-effort machine-ID resolver used as the offline-daemon fallback in
 * upstream `CliService.getLocalMachineId()`.
 */
export function readMachineIdFromDataDirSync(
  credentialsPath: string,
  options?: { env?: NodeJS.ProcessEnv }
): string | null {
  const env = options?.env ?? process.env;
  const envMachineId = parseValidMachineId(env.LODY_MACHINE_ID);
  if (envMachineId) {
    return envMachineId;
  }

  try {
    if (fs.existsSync(credentialsPath)) {
      const raw = fs.readFileSync(credentialsPath, 'utf8');
      const parsed = JSON.parse(raw) as { machine?: { machineId?: unknown } } | null;
      const fromCredentials = parseValidMachineId(
        typeof parsed?.machine?.machineId === 'string' ? parsed.machine.machineId : null
      );
      if (fromCredentials) {
        return fromCredentials;
      }
    }
  } catch {
    // Fall through to sibling `machine-id` on best-effort lookup.
  }

  try {
    const machineIdPath = getSiblingMachineIdPath(credentialsPath);
    if (!fs.existsSync(machineIdPath)) {
      return null;
    }
    return parseValidMachineId(fs.readFileSync(machineIdPath, 'utf8'));
  } catch {
    return null;
  }
}

const CLI_CREDENTIALS_ANCHOR = `function readMachineIdFromCliCredentials(): string | null {
  try {
    if (!fs.existsSync(CLI_CREDENTIALS_PATH)) {
      return null
    }

    const raw = fs.readFileSync(CLI_CREDENTIALS_PATH, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') {
      return null
    }

    const machine = (parsed as { machine?: unknown }).machine
    if (!machine || typeof machine !== 'object') {
      return null
    }

    const machineId = (machine as { machineId?: unknown }).machineId
    if (typeof machineId !== 'string' || !machineId.trim()) {
      return null
    }

    return machineId
  } catch {
    return null
  }
}`;

const CLI_CREDENTIALS_REPLACEMENT = `function readMachineIdFromCliCredentials(): string | null {
  return readMachineIdFromDataDirSync(CLI_CREDENTIALS_PATH)
}`;

/**
 * Build-time source transform for upstream `apps/electron/src/main/services/cli-service.ts`
 * so `CliService.getLocalMachineId()` also falls back to `<LODY_DATA_DIR>/machine-id`
 * in Local Mode when the daemon health probe is temporarily unreachable.
 */
export function transformUpstreamCliService(code: string, helperImportPath: string): string {
  if (code.includes('readMachineIdFromDataDirSync')) {
    return code;
  }

  const normalizedCode = code.replaceAll('\r\n', '\n');
  if (!normalizedCode.includes(CLI_CREDENTIALS_ANCHOR)) {
    throw new Error(
      '[lodynest] Upstream cli-service.ts no longer matches the readMachineIdFromCliCredentials() anchor; inspect whether upstream added machine-id fallback and update local-file-preview-policy.ts.'
    );
  }

  const normalizedImport = helperImportPath.replaceAll('\\', '/');
  const importLine = `import { readMachineIdFromDataDirSync } from ${JSON.stringify(normalizedImport)};\n`;
  return importLine + normalizedCode.replace(CLI_CREDENTIALS_ANCHOR, CLI_CREDENTIALS_REPLACEMENT);
}
