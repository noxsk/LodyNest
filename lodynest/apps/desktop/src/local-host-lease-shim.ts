/**
 * Zero-upstream-edit wrapper around `Lody/packages/shared/src/node/local-cli-host-lease.ts`.
 *
 * Isolates LodyNest's Local Mode CLI host lease endpoint (TCP `127.0.0.1:17799` on macOS/Linux,
 * `\\.\pipe\lodynest-lody-oss-agent-host-<uid>` on Windows) from official `Lody` (`17788`) and
 * `Lody OSS` (`17789`) so users can run Lody and LodyNest simultaneously on the same machine
 * with zero runtime or data interference.
 */
import * as upstreamLease from '@lody-shared-upstream/node/local-cli-host-lease';
import type { PlatformKind } from '@lody/shared/platform-kind';

export const LODYNEST_LOCAL_CLI_HOST_PORT = 17_799;
export const LODYNEST_CLOUD_CLI_HOST_PORT = 17_798;

export type {
  LocalCliHostEndpoint,
  LocalCliHostLease,
  LocalCliHostLeaseResult,
  LocalCliHostMode,
  LocalCliHostRecord,
} from '@lody-shared-upstream/node/local-cli-host-lease';

export const getE2eHostPipe = upstreamLease.getE2eHostPipe;

export function getLocalCliHostEndpoint(
  platform?: PlatformKind
): upstreamLease.LocalCliHostEndpoint {
  const base = upstreamLease.getLocalCliHostEndpoint(platform);
  // Respect explicit E2E overrides if present
  if (process.env.LODY_E2E === '1') {
    if (process.env.LODY_E2E_LOCAL_CLI_HOST_PORT?.trim() || process.env.LODY_E2E_LOCAL_CLI_HOST_PIPE?.trim()) {
      return base;
    }
  }
  if (base.kind === 'pipe') {
    const suffixIdx = base.path.indexOf('\\\\.\\pipe\\');
    if (suffixIdx === 0 && !base.path.startsWith('\\\\.\\pipe\\lodynest-')) {
      return {
        kind: 'pipe',
        path: `\\\\.\\pipe\\lodynest-${base.path.slice('\\\\.\\pipe\\'.length)}`,
      };
    }
    return base;
  }
  return {
    kind: 'tcp',
    host: base.host,
    port: base.port === 17_788 ? LODYNEST_CLOUD_CLI_HOST_PORT : LODYNEST_LOCAL_CLI_HOST_PORT,
  };
}

export function inspectLocalCliHost(
  endpoint: upstreamLease.LocalCliHostEndpoint = getLocalCliHostEndpoint(),
  timeoutMs?: number
): Promise<upstreamLease.LocalCliHostRecord | null> {
  return upstreamLease.inspectLocalCliHost(endpoint, timeoutMs);
}

export function acquireLocalCliHostLease(
  options: Parameters<typeof upstreamLease.acquireLocalCliHostLease>[0]
): Promise<upstreamLease.LocalCliHostLeaseResult> {
  return upstreamLease.acquireLocalCliHostLease({
    ...options,
    endpoint: options.endpoint ?? getLocalCliHostEndpoint(),
  });
}

export function requestLocalCliHostShutdown(
  options: Parameters<typeof upstreamLease.requestLocalCliHostShutdown>[0]
) {
  return upstreamLease.requestLocalCliHostShutdown({
    ...options,
    endpoint: options.endpoint ?? getLocalCliHostEndpoint(),
  });
}

export function requestLocalCliHostUpgrade(
  options: Parameters<typeof upstreamLease.requestLocalCliHostUpgrade>[0]
) {
  return upstreamLease.requestLocalCliHostUpgrade({
    ...options,
    endpoint: options.endpoint ?? getLocalCliHostEndpoint(),
  });
}
