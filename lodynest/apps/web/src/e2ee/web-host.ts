import { Context, Effect, Layer } from 'effect';
import {
  makePersonalAccountPairingStore,
  makePersonalCloudAccountPairingPorts,
  personalCloudDatabases,
  personalCloudHostPorts,
  personalEntry,
  personalEntryPins,
  portableCreation,
  type PersonalCloudConnection,
  type PersonalEntryOptions,
} from '@lody/client-e2ee';
import { browserClientCustody } from '@lody/e2ee-core/adapters/browser-custody';
import { indexedDbClientStores } from '@lody/e2ee-core/adapters/indexeddb';
import { LedgerFeedStore, WorkspaceScope } from '@lody/e2ee-core/services';
import { verifyPersonalOffer } from '@lody/e2ee-client';
import { browserDeviceLabel } from '@lody/shared/e2ee-device-notes';
import { normalizeHttpsOrigin } from '@lody/shared/e2ee-remote-pairing';
import type {
  E2eeRuntimeFactory,
  E2eeWorkspacePrepareInput,
  PlatformSessionState,
  ReadonlyStore,
} from '@lody/platform';

function webDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'LodyNest Web';
  const ua = navigator.userAgent;
  if (ua.includes('Mac')) return 'LodyNest Web · macOS';
  if (ua.includes('Windows')) return 'LodyNest Web · Windows';
  if (ua.includes('Linux')) return 'LodyNest Web · Linux';
  return 'LodyNest Web';
}

/**
 * Full browser personal E2EE host built directly on upstream `@lody/client-e2ee`
 * and `@lody/e2ee-core/adapters/browser-custody` (non-extractable WebCrypto AES-GCM-256 KEK
 * in IndexedDB, X-Wing HPKE, P-384 signing, checkpoint joins, account/automatic/remote machine pairing).
 */
export function webPersonalHost(
  client: PersonalCloudConnection['client'],
  run: PersonalEntryOptions['run']
) {
  let accountSession: ReadonlyStore<PlatformSessionState> | undefined;
  const deploymentUrl = normalizeHttpsOrigin(import.meta.env.VITE_CONVEX_DEPLOY_URL);
  const ingressUrl = normalizeHttpsOrigin(import.meta.env.VITE_SERVER_URL);
  const remoteMachineEndpoints =
    deploymentUrl && ingressUrl ? { deploymentUrl, ingressUrl } : undefined;
  const snapshotOrigin =
    ingressUrl ?? (typeof window !== 'undefined' ? window.location.origin : undefined);
  const snapshotRoutes = snapshotOrigin
    ? {
        origin: snapshotOrigin,
        sessionToken: () => Effect.succeed(null),
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          fetch(input, { ...init, credentials: 'include' }),
      }
    : undefined;
  const connection: PersonalCloudConnection = {
    client,
    ...(snapshotRoutes ? { snapshotRoutes } : {}),
    currentAccount: () =>
      Effect.sync(() => {
        const state = accountSession?.get();
        return state?.status === 'authenticated' ? state.user.id : null;
      }),
  };

  const stores = new Map<string, ReturnType<typeof makePersonalAccountPairingStore>>();
  const pairingPorts = makePersonalCloudAccountPairingPorts({
    ...connection,
    ...(snapshotRoutes ? { snapshotRoutes } : {}),
  });
  const creations = new Map<string, ReturnType<typeof portableCreation>>();
  const pendingNames = new Map<string, string>();
  const workspaceNames = new Map<string, string>();

  const creationFor = (accountId: string) => {
    let creation = creations.get(accountId);
    if (!creation) {
      creation = portableCreation({
        accountId,
        namespace: 'web',
        protection: 'browser-crypto',
        client,
        custody: (binding, databaseName) =>
          browserClientCustody({
            binding,
            databaseName,
            mode: 'create-or-open',
          }),
      });
      creations.set(accountId, creation);
    }
    return creation;
  };

  const entry = personalEntry({
    run,
    ...(remoteMachineEndpoints ? { remoteMachineEndpoints } : {}),
    pins: personalEntryPins('lody-e2ee:web:v1:entry-pins'),
    ports: (input) =>
      personalCloudHostPorts(
        {
          ...input,
          platformNamespace: 'web',
          client,
          ...(snapshotRoutes ? { snapshotRoutes } : {}),
        },
        {
          protection: 'browser-crypto',
          custody: (binding, candidateRequest) =>
            browserClientCustody({
              binding,
              candidateRequest,
              mode: input.mode,
              databaseName: personalCloudDatabases(binding, 'web').custody,
            }),
        }
      ),
    recordCreated: async (input) => {
      await creationFor(input.accountId).recordCreated(input);
      const name = input.requestId ? pendingNames.get(input.requestId) : undefined;
      if (name) workspaceNames.set(input.workspaceId, name);
    },
    accountPairing: {
      store: (accountId) => {
        let store = stores.get(accountId);
        if (!store) {
          store = makePersonalAccountPairingStore(accountId);
          stores.set(accountId, store);
        }
        return store;
      },
      relay: pairingPorts.relay,
      deviceName: webDeviceLabel(),
      deviceLabel: () => (typeof navigator !== 'undefined' ? browserDeviceLabel(navigator) : undefined),
      appendRecord: pairingPorts.appendRecord,
      historyBatch: pairingPorts.historyBatch,
      appendRecordsBatch: pairingPorts.appendRecordsBatch,
      workspaceName: (workspaceId) => workspaceNames.get(workspaceId) ?? null,
      requester: {
        workspaces: async () => {
          const listed = await pairingPorts.requester.workspaces();
          for (const ws of listed) workspaceNames.set(ws.workspaceId, ws.name);
          return listed;
        },
        history: pairingPorts.requester.history,
        historyBatch: pairingPorts.requester.historyBatch,
        joinSource: pairingPorts.requester.joinSource,
      },
    },
    ledgerRecords: (accountId, offer) => (view) =>
      Effect.scoped(
        Effect.gen(function* () {
          const verified = yield* Effect.fromResult(verifyPersonalOffer(offer));
          const scope = { accountId, workspaceId: offer.workspaceId, genesis: verified.genesis };
          const storage = yield* Layer.build(
            indexedDbClientStores({
              databaseName: personalCloudDatabases(scope, 'web').ledger,
              accountId,
              workspaceId: offer.workspaceId,
              mode: 'open-existing',
            }).pipe(Layer.provide(Layer.succeed(WorkspaceScope, { genesis: scope.genesis })))
          );
          const contents = yield* Context.get(storage, LedgerFeedStore).load(16384);
          return (
            contents?.records
              .map((record, index) => ({ record, position: contents.originCount + index }))
              .filter((row) => row.position < view.length) ?? []
          );
        })
      ),
  });

  const createRuntime: E2eeRuntimeFactory = (input) => {
    accountSession = input.session;
    return entry.createRuntime(input);
  };

  return {
    ...entry,
    createRuntime,
    close: async () => {
      await entry.close();
      for (const store of stores.values()) store.close();
      stores.clear();
    },
    prepareCreation: async (input: E2eeWorkspacePrepareInput) => {
      const creation = creationFor(input.accountId);
      const prepared = await creation.prepare(input);
      pendingNames.set(input.requestId, input.name);
      return prepared;
    },
  };
}
