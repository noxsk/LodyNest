import { Effect } from 'effect';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useAtomValue } from 'jotai';
import { e2eeRecoveryVaultFeatureEnabledAtom } from '@lody/components/atoms/settings';
import {
  E2eeRecoveryHostContext,
  type E2eeRecoveryHost,
} from '@lody/components/components/settings/e2ee/recovery-host';
import { convexClient } from '@lody/components/providers/convex-provider';
import { personalEntryRecovery, type PersonalEntryRecovery } from '@lody/client-e2ee';
import { chooseRecoveryFile, recoveryWorkspacesPort } from '@lody/client-e2ee/recovery-port';
import { makeRecoveryWorkspaces } from '@lody/client-e2ee/recovery-workspaces';
import type { E2eeWorkspaceRuntime } from '@lody/platform';
import { authClient } from '../auth';

function downloadRecoveryFile(file: Uint8Array): void {
  const blob = new Blob([new Uint8Array(file)], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lodynest-recovery-${new Date().toISOString().slice(0, 10)}.lodykey`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Browser E2EE Recovery Vault provider for LodyNest Web:
 * - Supports Recovery File + Argon2id Recovery Password natively.
 * - Omits `serviceLocator` so `@lody/client-e2ee` automatically binds files to `window.location.origin`.
 * - Omits `passkey` (`undefined`) so bare-IP self-hosted servers degrade cleanly without touching `lody.ai` RP.
 */
export function WebRecoveryHostProvider({
  getRuntime,
  children,
}: {
  getRuntime: () => E2eeWorkspaceRuntime | undefined;
  children: ReactNode;
}) {
  const enabled = useAtomValue(e2eeRecoveryVaultFeatureEnabledAtom);
  const session = authClient.useSession();
  const rawSession = session.data as
    | { user?: { id?: unknown }; session?: { id?: unknown } }
    | null
    | undefined;
  const identity =
    rawSession &&
    typeof rawSession === 'object' &&
    typeof rawSession.user?.id === 'string' &&
    typeof rawSession.session?.id === 'string'
      ? { accountId: rawSession.user.id, sessionId: rawSession.session.id }
      : null;
  const live = useRef(identity);
  live.current = identity;

  const accountId = identity?.accountId;
  const sessionId = identity?.sessionId;
  const key = `${accountId}:${sessionId}`;
  const [host, setHost] = useState<{ key: string; value: E2eeRecoveryHost }>();

  useEffect(() => {
    if (!enabled || !accountId || !sessionId) {
      setHost(undefined);
      return;
    }

    let enginePromise: Promise<ReturnType<typeof makeRecoveryWorkspaces>> | undefined;
    const port = recoveryWorkspacesPort({
      run: Effect.runPromise,
      chooseFile: () => chooseRecoveryFile(),
      saveFile: async (bytes) => {
        downloadRecoveryFile(bytes);
        return await chooseRecoveryFile();
      },
      defaultLabel: async () => 'LodyNest Web',
      engine: async () => {
        if (!enginePromise) {
          const requireRecovery = (): PersonalEntryRecovery => {
            const rt = getRuntime();
            const rec = rt ? personalEntryRecovery(rt) : null;
            if (!rec) throw new Error('e2ee_recovery_unavailable');
            return rec;
          };
          const commands: PersonalEntryRecovery = {
            restore: (workspaceId, offer, input) => requireRecovery().restore(workspaceId, offer, input),
            setup: (workspaceId, input) => requireRecovery().setup(workspaceId, input),
            revokeOtherRecoveryDevices: (workspaceId, input) =>
              requireRecovery().revokeOtherRecoveryDevices(workspaceId, input),
            abandonRecovery: (workspaceId, input) =>
              requireRecovery().abandonRecovery(workspaceId, input),
            ledgerDevices: (workspaceId) => requireRecovery().ledgerDevices(workspaceId),
          };
          enginePromise = Promise.resolve(
            makeRecoveryWorkspaces({
              platform: 'web',
              accountId,
              sessionId,
              currentSession: () => live.current,
              enabled: () => enabled,
              client: convexClient,
              // Passkey omitted intentionally on bare-IP self-hosted origins.
              commands,
            })
          );
        }
        return enginePromise;
      },
    });

    setHost({ key, value: { port } });
    return () => {
      setHost(undefined);
    };
  }, [accountId, sessionId, enabled, getRuntime, key]);

  const value = enabled && host?.key === key ? host.value : null;
  return (
    <E2eeRecoveryHostContext.Provider value={value}>{children}</E2eeRecoveryHostContext.Provider>
  );
}
