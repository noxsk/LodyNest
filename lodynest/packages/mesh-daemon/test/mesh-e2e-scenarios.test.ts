import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import {
  createDevicePossessionProof,
  decodePersonalPairingUri,
  generateDeviceKeyBundle,
  verifyControlLog,
  type DualClockSample,
} from '../../mesh-core/src/index.ts';
import {
  LodyNestMeshNode,
  MeshCenterServer,
  MeshSqliteStore,
  UpstreamLocalCliIpcAdapter,
  type LocalCliHostAdapter,
  type LocalSessionMessage,
  type LocalSessionSummary,
} from '../src/index.ts';

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMemoryHostAdapter(input: {
  machineId: string;
  workspaceId: string;
  workspaceName: string;
  sessions: LocalSessionSummary[];
  histories?: Record<string, LocalSessionMessage[]>;
}): {
  adapter: LocalCliHostAdapter;
  dispatchedTurns: Array<{ workspaceId: string; sessionId: string; userTurnId: string; text: string; requireOwnerToolApproval?: boolean }>;
  addSession: (s: LocalSessionSummary) => void;
} {
  const sessions = [...input.sessions];
  const histories = new Map<string, LocalSessionMessage[]>(
    Object.entries(input.histories ?? {}).map(([k, v]) => [k, [...v]])
  );
  const dispatchedTurns: Array<{
    workspaceId: string;
    sessionId: string;
    userTurnId: string;
    text: string;
    requireOwnerToolApproval?: boolean;
  }> = [];

  return {
    dispatchedTurns,
    addSession(s: LocalSessionSummary) {
      sessions.push(s);
    },
    adapter: {
      async getHostInfo() {
        return {
          machineId: input.machineId,
          cliOnline: true,
          workspaces: [{ workspaceId: input.workspaceId, name: input.workspaceName, slug: 'local' }],
        };
      },
      async listSessions(wsId) {
        return wsId === input.workspaceId ? [...sessions] : [];
      },
      async readSessionHistory(_wsId, sessionId) {
        return [...(histories.get(sessionId) ?? [])];
      },
      async sendSessionChat(req) {
        dispatchedTurns.push({
          workspaceId: req.workspaceId,
          sessionId: req.sessionId,
          userTurnId: req.userTurnId,
          text: req.text,
          requireOwnerToolApproval: req.requireOwnerToolApproval,
        });
        const list = histories.get(req.sessionId) ?? [];
        list.push({
          turnId: req.userTurnId,
          role: 'user',
          text: req.text,
          createdAt: Date.now(),
          requesterAccountId: req.requesterAccountId,
          requireOwnerToolApproval: req.requireOwnerToolApproval,
        });
        histories.set(req.sessionId, list);
        return { accepted: true, userTurnId: req.userTurnId, sessionId: req.sessionId };
      },
      async cancelSession() {
        return { cancelled: true };
      },
    },
  };
}

/**
 * Spike A: Real Unix-socket local IPC daemon matching upstream Lody CLI's
 * `/healthz`, `/state`, `/session-control`, and `/machine-rpc` endpoints.
 */
async function startMockUpstreamLocalCliUnixSockets(dir: string): Promise<{
  runFilePath: string;
  chatCalls: Array<{ sessionId: string; userTurnId: string; message: string }>;
  close: () => Promise<void>;
}> {
  const runDir = path.join(dir, 'run');
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const socketPath = path.join(runDir, 'probe.sock');
  const controlSocketPath = path.join(runDir, 'control.sock');
  const runFilePath = path.join(runDir, 'daemon.json');
  const token = crypto.randomBytes(32).toString('hex');
  const machineId = 'mach_local_a';
  const chatCalls: Array<{ sessionId: string; userTurnId: string; message: string }> = [];

  const checkToken = (req: http.IncomingMessage, res: http.ServerResponse, requireControl = false): boolean => {
    if (req.headers['x-lody-local-token'] !== token) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'local_ipc_unauthorized' }));
      return false;
    }
    if (requireControl && req.headers['x-lody-local-control'] !== '1') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'missing_local_control_header' }));
      return false;
    }
    return true;
  };

  const probeServer = http.createServer((req, res) => {
    if (!checkToken(req, res)) return;
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, machineId, pid: process.pid }));
      return;
    }
    if (req.url === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          workspaces: [{ workspaceId: 'lw_real_a', name: 'Alice Running Local', slug: 'local' }],
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const controlServer = http.createServer((req, res) => {
    if (!checkToken(req, res, true)) return;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      if (req.url === '/machine-rpc' && body.method === 'session/live-status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            sessions: [{ sessionId: 'sess_live_1', title: 'Live Local Agent', status: 'running', updatedAt: 1000 }],
          })
        );
        return;
      }
      if (req.url === '/machine-rpc' && body.method === 'session/history-read') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            items: [
              { id: 't0', role: 'user', text: 'initial local prompt', createdAt: 1000 },
              ...chatCalls.map((c) => ({
                id: c.userTurnId,
                role: 'user',
                text: c.message,
                createdAt: 2000,
              })),
            ],
          })
        );
        return;
      }
      if (req.url === '/session-control' && body.type === 'session/chat') {
        chatCalls.push({
          sessionId: String(body.sessionId),
          userTurnId: String(body.userTurnId),
          message: String(body.message),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, responses: [{ type: 'session/chat_ack', userTurnId: body.userTurnId }] }));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ ok: false }));
    });
  });

  await new Promise<void>((r) => probeServer.listen(socketPath, r));
  await new Promise<void>((r) => controlServer.listen(controlSocketPath, r));
  fs.writeFileSync(
    runFilePath,
    JSON.stringify({
      pid: process.pid,
      socketPath,
      controlSocketPath,
      token,
      version: '0.115.0',
      startedAt: new Date().toISOString(),
    }),
    { mode: 0o600 }
  );

  return {
    runFilePath,
    chatCalls,
    close: async () => {
      await Promise.all([
        new Promise<void>((r) => probeServer.close(() => r())),
        new Promise<void>((r) => controlServer.close(() => r())),
      ]);
      try { fs.unlinkSync(socketPath); } catch {}
      try { fs.unlinkSync(controlSocketPath); } catch {}
    },
  };
}

test('Scenario 1 + Spike A: Personal pairing code & LAN SPAKE2 short code bridge to running local CLI Unix sockets with zero migration & strict idempotency', async () => {
  const dirCli = mkTempDir('ln-cli-');
  const dirA = mkTempDir('ln-node-a-');
  const dirB = mkTempDir('ln-node-b-');

  const localCli = await startMockUpstreamLocalCliUnixSockets(dirCli);
  const adapterA = new UpstreamLocalCliIpcAdapter({
    localDataDir: dirCli,
    runFilePath: localCli.runFilePath,
  });
  const hostB = createMemoryHostAdapter({
    machineId: 'mach_b',
    workspaceId: 'lw_b_untouched',
    workspaceName: 'B Local',
    sessions: [{ workspaceId: 'lw_b_untouched', sessionId: 'sess_b_1', title: 'B Local Session', status: 'idle', updatedAt: 500 }],
  });

  const nodeA = new LodyNestMeshNode({ dataDir: dirA, localHostAdapter: adapterA, deviceName: 'Alice MacBook' });
  const nodeB = new LodyNestMeshNode({ dataDir: dirB, localHostAdapter: hostB.adapter, deviceName: 'Alice Studio' });

  try {
    // A creates Personal network in 1 click by opening pairing (also tests LAN short code SPAKE2!)
    const pairing = await nodeA.startPersonalPairing({ withLanShortCode: true, enableMdns: false });
    assert.ok(pairing.pairUri.startsWith('lodynest://pair/v1?c='));
    assert.ok(pairing.lanShortCode && pairing.pairSessionId);
    assert.equal(nodeA.getSnapshot().networkMode, 'personal');

    // Verify LAN SPAKE2 short-code handshake succeeds with correct code and rejects wrong code
    const originA = nodeA.getSnapshot().centerEndpoints[0]!;
    const lanRes = await nodeB.joinWithLanShortCode({
      origin: originA,
      pairSessionId: pairing.pairSessionId!,
      shortCode: pairing.lanShortCode!,
      deviceName: 'Alice Studio',
    });
    assert.equal(lanRes.verified, true);
    assert.equal(lanRes.sharedKey.length, 32);

    // Full 128-bit pairing code flow: B submits blind request -> A explicitly approves -> B joins
    const pendingB = await nodeB.submitPersonalPairingRequest({
      pairUri: pairing.pairUri,
      deviceName: 'Alice Studio',
      deviceClass: 'personal',
    });
    const approved = await nodeA.approvePersonalPairingRequest({
      lookupId: pairing.lookupId,
      pairSecret: pairing.pairSecret,
    });
    assert.equal(approved.deviceName, 'Alice Studio');

    const snapB = await nodeB.finalizePersonalPairingJoin({
      pending: pendingB,
      submitPossessProof: async (proof) => {
        await nodeA.bindApprovedDevice({
          deviceName: pendingB.deviceName,
          deviceClass: pendingB.deviceClass,
          bundle: pendingB.pendingSecret.publicBundle,
          proof,
        });
      },
    });
    assert.equal(snapB.initialized, true);
    assert.equal(snapB.networkId, nodeA.getSnapshot().networkId);
    // Safe default: B stays outbound-only!
    assert.equal(snapB.listenPort, null);

    // B's unified loopback workspaces include BOTH its untouched local lw_b_untouched AND A's live lw_real_a!
    const unified = await nodeB.listUnifiedWorkspaces();
    assert.ok(unified.some((w) => w.id === 'lw_b_untouched' && w.originKind === 'local'));
    assert.ok(unified.some((w) => w.hostDeviceId === nodeA.getSnapshot().deviceId && w.originKind === 'own-remote'));

    // B sends a message to A's already-running live local CLI session (over direct or relay)
    const fixedReqId = 'req_scen1_001';
    const send1 = await nodeB.sendRemoteMessage({
      targetDeviceId: nodeA.getSnapshot().deviceId!,
      workspaceId: 'lw_real_a',
      sessionId: 'sess_live_1',
      text: 'Hello running local CLI from Device B!',
      requestId: fixedReqId,
    });
    assert.equal(send1.result.status, 'completed');
    assert.equal(localCli.chatCalls.length, 1);
    assert.equal(localCli.chatCalls[0]!.message, 'Hello running local CLI from Device B!');

    // Scenario 5: Retry EXACT same requestId (e.g. after path switch) -> strictly deduplicated, CLI runs ONCE!
    const send2 = await nodeB.sendRemoteMessage({
      targetDeviceId: nodeA.getSnapshot().deviceId!,
      workspaceId: 'lw_real_a',
      sessionId: 'sess_live_1',
      text: 'Hello running local CLI from Device B!',
      requestId: fixedReqId,
    });
    assert.equal(send2.result.deduplicated, true);
    assert.equal(localCli.chatCalls.length, 1);

    // Reading history from B shows the persisted message on A's live local CLI
    const hist = await nodeB.readRemoteHistory(
      nodeA.getSnapshot().deviceId!,
      'lw_real_a',
      'sess_live_1'
    );
    assert.equal(hist.history.length, 2);
  } finally {
    await nodeB.stop();
    await nodeA.stop();
    nodeB.close();
    nodeA.close();
    await localCli.close();
    fs.rmSync(dirCli, { recursive: true, force: true });
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('Scenarios 2, 3, 6, 7, 8: Team Center mode, per-session grant isolation, workspace snapshot vs future, 15m freshness + standby denial, offline K_session replica & rejoin non-revival', async () => {
  const dirA = mkTempDir('ln-team-a-');
  const dirC = mkTempDir('ln-team-c-');
  const dirStandby = mkTempDir('ln-standby-');

  let clockWall = 1_750_000_000_000;
  let clockMono = 50_000;
  const clock = (): DualClockSample => ({ wallMs: clockWall, monotonicMs: clockMono });

  const hostA = createMemoryHostAdapter({
    machineId: 'mach_a',
    workspaceId: 'lw_alice',
    workspaceName: 'Alice Work',
    sessions: [
      { workspaceId: 'lw_alice', sessionId: 's1', title: 'Shared Design Review', status: 'idle', updatedAt: 100 },
      { workspaceId: 'lw_alice', sessionId: 's2', title: 'PRIVATE PAYROLL NOTES', status: 'idle', updatedAt: 200 },
    ],
    histories: {
      s1: [{ turnId: 't1', role: 'user', text: 'Review mesh protocol', createdAt: 100 }],
      s2: [{ turnId: 't2', role: 'user', text: 'CONFIDENTIAL_SALARY_999', createdAt: 200 }],
    },
  });
  const hostC = createMemoryHostAdapter({
    machineId: 'mach_c',
    workspaceId: 'lw_carol',
    workspaceName: 'Carol Local',
    sessions: [],
  });

  const nodeA = new LodyNestMeshNode({
    dataDir: dirA,
    localHostAdapter: hostA.adapter,
    deviceName: 'Alice Center',
    getClock: clock,
  });
  const nodeC = new LodyNestMeshNode({
    dataDir: dirC,
    localHostAdapter: hostC.adapter,
    deviceName: 'Carol Laptop',
    getClock: clock,
  });

  try {
    // 1. Start in Personal Mode, then upgrade IN-PLACE to Team Mode (networkId unchanged!)
    const snapPersonal = await nodeA.createNetwork({
      mode: 'personal',
      port: 0,
      ownerDisplayName: 'Alice',
      deviceName: 'Alice Center',
    });
    const snapTeam = await nodeA.upgradeToTeamMode({
      ownerEmail: 'alice@team.local',
      ownerPassword: 'AliceStrongPassword!2026',
      ownerDisplayName: 'Alice',
    });
    assert.equal(snapTeam.networkMode, 'team');
    assert.equal(snapTeam.networkId, snapPersonal.networkId);

    // 2. Alice invites Carol via SignedInviteOffer; Carol joins
    const invite = await nodeA.createTeamInvite({
      role: 'member',
      maxUses: 1,
      targetEmail: 'carol@team.local',
      approvalMode: 'signed-offer',
    });
    const joinC = await nodeC.joinTeamWithInvite({
      inviteUri: invite.inviteUri,
      email: 'carol@team.local',
      displayName: 'Carol',
      password: 'CarolStrongPassword!2026',
      deviceName: 'Carol Laptop',
    });
    assert.equal(joinC.status, 'admitted');
    await nodeA.syncControlLogFromCenter();

    // 3. Before grant: Carol sees ZERO private titles from Alice
    const beforeGrantWs = await nodeC.listRemoteWorkspaces(nodeA.getSnapshot().deviceId!);
    assert.equal(beforeGrantWs.workspaces.length, 0);

    // 4. Alice grants Carol read-only on single session `s1` with `relay-only` (hiding Alice's IP!)
    const grantS1 = await nodeA.upsertGrant({
      granteeAccountId: nodeC.getSnapshot().accountId!,
      scope: { kind: 'session', workspaceId: 'lw_alice', sessionId: 's1' },
      capabilities: {
        read: true,
        propose: false,
        execute: false,
        executeToolPolicy: 'owner-approve-sensitive',
        hostTerminal: false,
        hostFiles: false,
      },
      transportPolicy: 'relay-only',
    });
    await nodeC.syncControlLogFromCenter();
    await nodeC.refreshFreshness();

    // Discovery hides Alice's direct IP when relay-only!
    const resolvedC = await nodeC.resolvePeerTransport(nodeA.getSnapshot().deviceId!);
    assert.equal(resolvedC.transportPolicy, 'relay-only');
    assert.equal(resolvedC.endpoints.length, 0);

    // Carol sees ONLY s1 + minimal stub (never s2!), can read s1, CANNOT execute s1!
    const afterGrantWs = await nodeC.listRemoteWorkspaces(nodeA.getSnapshot().deviceId!);
    assert.equal(afterGrantWs.workspaces.length, 1);
    assert.equal(afterGrantWs.workspaces[0]!.minimalStub, true);
    assert.deepEqual(
      afterGrantWs.workspaces[0]!.sessions.map((s) => s.sessionId),
      ['s1']
    );
    const histS1 = await nodeC.readRemoteHistory(nodeA.getSnapshot().deviceId!, 'lw_alice', 's1');
    assert.equal(histS1.history[0]!.text, 'Review mesh protocol');

    await assert.rejects(
      () =>
        nodeC.sendRemoteMessage({
          targetDeviceId: nodeA.getSnapshot().deviceId!,
          workspaceId: 'lw_alice',
          sessionId: 's1',
          text: 'Attempt unauthorized execute',
        }),
      /action_not_permitted/
    );

    // 5. Scenario 3: Share whole workspace with default snapshot (includeFutureSessions: false) -> new s3 hidden!
    const wsGrant = await nodeA.upsertGrant({
      granteeAccountId: nodeC.getSnapshot().accountId!,
      scope: {
        kind: 'workspace',
        workspaceId: 'lw_alice',
        sessionIdsSnapshot: ['s1'],
        includeFutureSessions: false,
      },
      capabilities: {
        read: true,
        propose: false,
        execute: false,
        executeToolPolicy: 'owner-approve-sensitive',
        hostTerminal: false,
        hostFiles: false,
      },
    });
    hostA.addSession({ workspaceId: 'lw_alice', sessionId: 's3', title: 'Future Session 3', status: 'idle', updatedAt: 300 });
    await nodeC.syncControlLogFromCenter();
    const snapWsView = await nodeC.listRemoteWorkspaces(nodeA.getSnapshot().deviceId!);
    assert.deepEqual(snapWsView.workspaces[0]!.sessions.map((s) => s.sessionId), ['s1']);

    // Explicitly enable includeFutureSessions -> s3 becomes visible!
    await nodeA.upsertGrant({
      grantId: wsGrant.grantId,
      granteeAccountId: nodeC.getSnapshot().accountId!,
      scope: {
        kind: 'workspace',
        workspaceId: 'lw_alice',
        sessionIdsSnapshot: ['s1'],
        includeFutureSessions: true,
      },
      capabilities: {
        read: true,
        propose: false,
        execute: true,
        executeToolPolicy: 'owner-approve-sensitive',
        hostTerminal: false,
        hostFiles: false,
      },
    });
    await nodeC.syncControlLogFromCenter();
    const futureWsView = await nodeC.listRemoteWorkspaces(nodeA.getSnapshot().deviceId!);
    assert.ok(futureWsView.workspaces[0]!.sessions.some((s) => s.sessionId === 's3'));

    // Cross-account execute carries requireOwnerToolApproval = true!
    const execC = await nodeC.sendRemoteMessage({
      targetDeviceId: nodeA.getSnapshot().deviceId!,
      workspaceId: 'lw_alice',
      sessionId: 's1',
      text: 'Authorized execute with owner tool approval',
    });
    assert.equal(execC.result.requireOwnerToolApproval, true);
    assert.equal(hostA.dispatchedTurns[0]!.requireOwnerToolApproval, true);

    // 6. Scenario 8: Publish K_session encrypted replicas for s1 (shared) and s2 (private)
    await nodeA.revokeGrant(wsGrant.grantId);
    await nodeC.syncControlLogFromCenter();
    await nodeA.publishSessionReplica({
      workspaceId: 'lw_alice',
      workspaceDisplayName: 'Alice Work',
      sessionId: 's1',
      title: 'Shared Design Review',
      messages: [{ turnId: 't1', role: 'user', text: 'Encrypted replica history of s1', createdAt: 100 }],
      attachments: [
        { attachmentId: 'att_1', mimeType: 'text/plain', bytes: Buffer.from('diagram-v1-bytes') },
      ],
    });
    await nodeA.publishSessionReplica({
      workspaceId: 'lw_alice',
      workspaceDisplayName: 'Alice Work',
      sessionId: 's2',
      title: 'PRIVATE PAYROLL NOTES',
      messages: [{ turnId: 't2', role: 'user', text: 'CONFIDENTIAL_SALARY_999', createdAt: 200 }],
    });

    // Carol decrypts s1 replica + attachment, CANNOT access s2 replica!
    const replicaS1 = await nodeC.readSessionFromReplica({ workspaceId: 'lw_alice', sessionId: 's1' });
    assert.equal(replicaS1.metaCard.title, 'Shared Design Review');
    assert.equal(replicaS1.messages[0]!.text, 'Encrypted replica history of s1');
    assert.equal(replicaS1.attachments.get('att_1')?.toString('utf8'), 'diagram-v1-bytes');
    await assert.rejects(
      () => nodeC.readSessionFromReplica({ workspaceId: 'lw_alice', sessionId: 's2' }),
      /No authorized K_session envelope/
    );

    // 7. Scenario 6: Standby center MUST reject freshness lease renewal!
    const standbyStore = new MeshSqliteStore(path.join(dirStandby, 'standby.sqlite'));
    standbyStore.replaceControlLog(nodeA.sqliteStore.getControlLog());
    const standbyCenter = new MeshCenterServer({
      dataDir: dirStandby,
      store: standbyStore,
      centerSecret: generateDeviceKeyBundle(),
      role: 'standby',
      port: 0,
      listenHost: '127.0.0.1',
    });
    const standbyInfo = await standbyCenter.start();
    try {
      const res = await new Promise<number>((resolve, reject) => {
        const req = https.request(
          {
            host: '127.0.0.1',
            port: standbyInfo.port,
            path: '/mesh/v1/freshness?nonce=0123456789abcdef',
            method: 'GET',
            rejectUnauthorized: false,
          },
          (r: http.IncomingMessage) => resolve(r.statusCode ?? 0)
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(res, 403);
    } finally {
      await standbyCenter.stop();
      standbyStore.close();
    }

    // 8. Scenario 7: Revoke grant & remove Carol, then Carol rejoins with new invite -> old grant MUST NOT revive!
    await nodeA.revokeGrant(grantS1.grantId);
    await nodeA.removeTeamAccount(nodeC.getSnapshot().accountId!, 'offboarded');
    await nodeC.stop();

    const dirC2 = mkTempDir('ln-team-c2-');
    const nodeC2 = new LodyNestMeshNode({
      dataDir: dirC2,
      localHostAdapter: hostC.adapter,
      deviceName: 'Carol Rejoined Laptop',
      getClock: clock,
    });
    try {
      const invite2 = await nodeA.createTeamInvite({
        role: 'member',
        maxUses: 1,
        targetEmail: 'carol@team.local',
        approvalMode: 'signed-offer',
      });
      const rejoin = await nodeC2.joinTeamWithInvite({
        inviteUri: invite2.inviteUri,
        email: 'carol@team.local',
        displayName: 'Carol Rejoined',
        password: 'CarolNewPassword!2026',
      });
      assert.equal(rejoin.status, 'admitted');
      await nodeA.syncControlLogFromCenter();

      // Rejoined Carol has a NEW membershipId and sees ZERO prior grants!
      const rejoinedWs = await nodeC2.listRemoteWorkspaces(nodeA.getSnapshot().deviceId!);
      assert.equal(rejoinedWs.workspaces.length, 0);
    } finally {
      await nodeC2.stop();
      nodeC2.close();
      fs.rmSync(dirC2, { recursive: true, force: true });
    }
  } finally {
    await nodeC.stop();
    await nodeA.stop();
    nodeC.close();
    nodeA.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirC, { recursive: true, force: true });
    fs.rmSync(dirStandby, { recursive: true, force: true });
  }
});

test('Scenario 9: Backup restore in recovery-readonly reconciles missing revocations, rotates controlTerm, and executionEpoch fences old host', async () => {
  const dirA = mkTempDir('ln-failover-a-');
  const dirB = mkTempDir('ln-failover-b-');
  const dirRec = mkTempDir('ln-recovery-');

  const hostA = createMemoryHostAdapter({
    machineId: 'mach_a',
    workspaceId: 'lw_a',
    workspaceName: 'Alice A',
    sessions: [{ workspaceId: 'lw_a', sessionId: 's1', title: 'Migrate Me', status: 'idle', updatedAt: 100 }],
  });
  const hostB = createMemoryHostAdapter({
    machineId: 'mach_b',
    workspaceId: 'lw_a',
    workspaceName: 'Alice B',
    sessions: [{ workspaceId: 'lw_a', sessionId: 's1', title: 'Migrate Me', status: 'idle', updatedAt: 100 }],
  });

  const nodeA = new LodyNestMeshNode({ dataDir: dirA, localHostAdapter: hostA.adapter, deviceName: 'Alice A' });
  const nodeB = new LodyNestMeshNode({ dataDir: dirB, localHostAdapter: hostB.adapter, deviceName: 'Alice B' });

  try {
    await nodeA.createNetwork({
      mode: 'team',
      port: 0,
      ownerEmail: 'alice@corp.local',
      ownerPassword: 'OwnerPassword!2026',
      deviceName: 'Alice A',
    });

    // Pair device B
    const pairing = await nodeA.startPersonalPairing();
    const pendingB = await nodeB.submitPersonalPairingRequest({ pairUri: pairing.pairUri, deviceName: 'Alice B' });
    await nodeA.approvePersonalPairingRequest({ lookupId: pairing.lookupId, pairSecret: pairing.pairSecret });
    await nodeB.finalizePersonalPairingJoin({
      pending: pendingB,
      submitPossessProof: async (proof) => {
        await nodeA.bindApprovedDevice({
          deviceName: pendingB.deviceName,
          deviceClass: pendingB.deviceClass,
          bundle: pendingB.pendingSecret.publicBundle,
          proof,
        });
      },
    });

    // Export backup BEFORE revoking an extra lost device C
    const backup = await nodeA.exportTeamCenterBackup();
    const lostDev = generateDeviceKeyBundle();
    await nodeA.bindApprovedDevice({
      deviceName: 'Lost Laptop',
      deviceClass: 'personal',
      bundle: lostDev.publicBundle,
      proof: createDevicePossessionProof({
        networkId: backup.networkId,
        accountId: nodeA.getSnapshot().accountId!,
        secretBundle: lostDev,
      }),
    });
    await nodeA.revokeDevice(nodeA.getSnapshot().accountId!, lostDev.deviceId, 'stolen');
    await nodeB.syncControlLogFromCenter();
    const peerLogWithRevocation = nodeB.sqliteStore.getControlLog();

    // Migrate execution ownership of s1 from A -> B (`executionEpoch = 1`)
    const mig = await nodeA.migrateExecutionOwnership({
      workspaceId: 'lw_a',
      sessionId: 's1',
      toDeviceId: nodeB.getSnapshot().deviceId!,
    });
    assert.equal(mig.executionEpoch, 1);

    // Old host A is now fenced from accepting new execution on s1!
    await nodeB.syncControlLogFromCenter();
    await assert.rejects(
      () =>
        nodeB.sendRemoteMessage({
          targetDeviceId: nodeA.getSnapshot().deviceId!,
          workspaceId: 'lw_a',
          sessionId: 's1',
          text: 'Should be fenced on old host A',
          executionEpoch: 0,
        }),
      /execution_epoch_stale/
    );

    // Boot Recovery Center from lagging backup in `recovery-readonly`
    const recStore = new MeshSqliteStore(path.join(dirRec, 'rec.sqlite'));
    recStore.replaceControlLog(backup.controlLog);
    const recCenterSecret = generateDeviceKeyBundle();
    const recServer = new MeshCenterServer({
      dataDir: dirRec,
      store: recStore,
      centerSecret: recCenterSecret,
      role: 'recovery-readonly',
      port: 0,
      listenHost: '127.0.0.1',
    });
    const recStarted = await recServer.start();
    try {
      // Owner reconciles lagging backup + peer log and promotes Recovery Center to controlTerm = 2
      const promoted = await nodeA.promoteRecoveryCenter({
        targetCenterOrigin: recStarted.origin,
        targetCenterDeviceId: recCenterSecret.deviceId,
        targetCenterPublicKey: recCenterSecret.publicBundle.signPk,
        backupLog: backup.controlLog,
        peerLogs: [peerLogWithRevocation],
        targetCaCertPem: recServer.rootCaCertPem,
      });
      assert.equal(promoted.controlTerm, 2);
      assert.equal(recServer.currentRole, 'primary');

      const finalState = verifyControlLog(recStore.getControlLog());
      assert.equal(finalState.networkId, backup.networkId);
      assert.equal(finalState.controlTerm, 2);
      // Revocation of lostDev survived backup lag!
      assert.equal(finalState.revokedDeviceIds.has(lostDev.deviceId), true);
    } finally {
      await recServer.stop();
      recStore.close();
    }
  } finally {
    await nodeB.stop();
    await nodeA.stop();
    nodeB.close();
    nodeA.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
    fs.rmSync(dirRec, { recursive: true, force: true });
  }
});

test('Security regressions: unauthed control log denied, LAN SPAKE2 3-attempt lockout & unauthed status denied, full LAN short-code join + approval end-to-end', async () => {
  const dirA = mkTempDir('ln-sec-a-');
  const dirB = mkTempDir('ln-sec-b-');

  const hostA = createMemoryHostAdapter({
    machineId: 'mach_sec_a',
    workspaceId: 'lw_sec_a',
    workspaceName: 'Sec A',
    sessions: [],
  });
  const hostB = createMemoryHostAdapter({
    machineId: 'mach_sec_b',
    workspaceId: 'lw_sec_b',
    workspaceName: 'Sec B',
    sessions: [],
  });

  const nodeA = new LodyNestMeshNode({
    dataDir: dirA,
    localHostAdapter: hostA.adapter,
    deviceName: 'Sec Node A',
  });
  const nodeB = new LodyNestMeshNode({
    dataDir: dirB,
    localHostAdapter: hostB.adapter,
    deviceName: 'Sec Node B',
  });

  const rawHttpsRequest = (origin: string, pathname: string, method = 'GET', body?: unknown) =>
    new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const u = new URL(pathname, origin);
      const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined;
      const req = https.request(
        {
          hostname: u.hostname,
          port: Number(u.port),
          path: u.pathname + u.search,
          method,
          rejectUnauthorized: false,
          headers: payload
            ? { 'content-type': 'application/json', 'content-length': String(payload.length) }
            : undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            try {
              resolve({
                status: res.statusCode ?? 0,
                body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>,
              });
            } catch {
              resolve({ status: res.statusCode ?? 0, body: {} });
            }
          });
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  try {
    const snapA = await nodeA.createNetwork({
      mode: 'personal',
      port: 0,
      ownerDisplayName: 'Alice',
      deviceName: 'Sec Node A',
    });
    const originA = `https://127.0.0.1:${snapA.listenPort}`;

    // 1. Unauthenticated GET /mesh/v1/control/log & POST /mesh/v1/control/append MUST return 401
    const unauthedLog = await rawHttpsRequest(originA, '/mesh/v1/control/log', 'GET');
    assert.equal(unauthedLog.status, 401);
    const unauthedAppend = await rawHttpsRequest(originA, '/mesh/v1/control/append', 'POST', {
      record: {},
    });
    assert.equal(unauthedAppend.status, 401);

    // 2. Start LAN short-code pairing session and test 3-attempt lockout with wrong short codes
    const pair1 = await nodeA.startPersonalPairing({
      withLanShortCode: true,
      enableMdns: false,
      ttlMs: 120_000,
    });
    assert.ok(pair1.lanShortCode && pair1.pairSessionId);

    // Before any peer completes SPAKE2, status poll returns 404 (no pending peer leaked)
    const beforePeerStatus = await rawHttpsRequest(
      originA,
      `/mesh/v1/pair/lan/status/${encodeURIComponent(pair1.pairSessionId)}`,
      'GET'
    );
    assert.equal(beforePeerStatus.status, 404);

    // 3 wrong short codes lock the session
    for (let attempt = 0; attempt < 3; attempt++) {
      await assert.rejects(
        () =>
          nodeB.joinWithLanShortCode({
            origin: originA,
            pairSessionId: pair1.pairSessionId!,
            shortCode: 'ZZZZ-ZZZZ',
            deviceName: 'Attacker',
          }),
        /invalid_short_code|lan_pair_locked/
      );
    }
    // Even the REAL code is now rejected because the session is locked!
    await assert.rejects(
      () =>
        nodeB.joinWithLanShortCode({
          origin: originA,
          pairSessionId: pair1.pairSessionId!,
          shortCode: pair1.lanShortCode!,
          deviceName: 'Late Device',
        }),
      /lan_pair_session_invalid_or_locked|lan_pair_locked/
    );

    // 3. Fresh LAN short-code session succeeds end-to-end (2-round SPAKE2 -> Owner Approve -> Finalize)
    const pair2 = await nodeA.startPersonalPairing({
      withLanShortCode: true,
      enableMdns: false,
      ttlMs: 120_000,
    });
    assert.ok(pair2.lanShortCode && pair2.pairSessionId);
    const joined = await nodeB.joinWithLanShortCode({
      origin: originA,
      pairSessionId: pair2.pairSessionId,
      shortCode: pair2.lanShortCode,
      deviceName: 'Sec Node B',
      deviceClass: 'personal',
    });
    assert.equal(joined.verified, true);

    // Unauthenticated status poll after SPAKE2 confirmation MUST return 401
    const unauthedStatus = await rawHttpsRequest(
      originA,
      `/mesh/v1/pair/lan/status/${encodeURIComponent(pair2.pairSessionId)}`,
      'GET'
    );
    assert.equal(unauthedStatus.status, 401);

    // Before approval: status is awaiting_owner_approval
    const beforeApprove = await nodeB.finalizeLanShortCodeJoin({
      origin: originA,
      pairSessionId: pair2.pairSessionId,
      sharedKey: joined.sharedKey,
      tlsCertSha256Hex: joined.tlsCertSha256Hex,
      pendingSecret: joined.pendingSecret,
      deviceName: 'Sec Node B',
      deviceClass: 'personal',
    });
    assert.equal(beforeApprove.status, 'awaiting_owner_approval');

    // Owner approves the LAN short-code peer
    const approved = await nodeA.approvePersonalPairingRequest({
      lookupId: pair2.lookupId,
      pairSecret: pair2.pairSecret,
      pairSessionId: pair2.pairSessionId,
    });
    assert.equal(approved.approvedDeviceId, joined.pendingSecret.deviceId);

    // Node B finalizes and joins the exact same Mesh network!
    const afterApprove = await nodeB.finalizeLanShortCodeJoin({
      origin: originA,
      pairSessionId: pair2.pairSessionId,
      sharedKey: joined.sharedKey,
      tlsCertSha256Hex: joined.tlsCertSha256Hex,
      pendingSecret: joined.pendingSecret,
      deviceName: 'Sec Node B',
      deviceClass: 'personal',
    });
    assert.equal(afterApprove.status, 'approved');
    if (afterApprove.status === 'approved') {
      assert.equal(afterApprove.snapshot.networkId, snapA.networkId);
      assert.equal(afterApprove.snapshot.devicesCount, 2);
    }
  } finally {
    await nodeB.stop();
    await nodeA.stop();
    nodeB.close();
    nodeA.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('Connection address policy: defaults to LAN-only inbound + endpoints, updates TLS SANs & pairing URIs when Tailscale/Public are configured', async () => {
  const dirA = mkTempDir('ln-mesh-addr-');
  const hostA = createMemoryHostAdapter({
    machineId: 'mach_addr_a',
    workspaceId: 'lw_addr_a',
    workspaceName: 'Addr Workspace',
    sessions: [],
  });
  let simulatedRemoteIp = '192.168.1.88';

  const nodeA = new LodyNestMeshNode({
    dataDir: dirA,
    localHostAdapter: hostA.adapter,
    deviceName: 'Addr Center',
    resolveRemoteAddress: () => simulatedRemoteIp,
  });

  const probeInfo = (port: number, hostHeader?: string) =>
    new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = https.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/mesh/v1/info',
          method: 'GET',
          rejectUnauthorized: false,
          headers: hostHeader ? { host: hostHeader } : undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>,
            });
          });
        }
      );
      req.on('error', reject);
      req.end();
    });

  const probeWsUpgradeStatus = (port: number, pathname: string) =>
    new Promise<number>((resolve, reject) => {
      const sock = tls.connect({
        host: '127.0.0.1',
        port,
        rejectUnauthorized: false,
      });
      sock.once('secureConnect', () => {
        sock.write(
          `GET ${pathname} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`
        );
      });
      let buf = '';
      sock.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const lineEnd = buf.indexOf('\r\n');
        if (lineEnd !== -1) {
          const statusLine = buf.slice(0, lineEnd);
          const match = statusLine.match(/^HTTP\/1\.1\s+(\d{3})/);
          sock.destroy();
          resolve(match ? Number(match[1]) : 0);
        }
      });
      sock.on('error', reject);
    });

  try {
    const created = await nodeA.createNetwork({
      mode: 'personal',
      port: 0,
      listenHost: '127.0.0.1',
      ownerDisplayName: 'Alice',
      deviceName: 'Addr Center',
    });
    const port = created.listenPort!;
    const originalPin = created.caFingerprint;
    assert.ok(originalPin);
    assert.deepEqual(created.connectionAddresses, {
      allowLan: true,
      allowTailscale: false,
      allowPublic: false,
    });

    // 1. Default LAN-only policy: accepts LAN & loopback, rejects Tailscale, Public, and reverse-proxied Public Host
    simulatedRemoteIp = '192.168.1.88';
    const lanRes = await probeInfo(port);
    assert.equal(lanRes.status, 200);
    assert.deepEqual(lanRes.body['allowedInboundScopes'], {
      lan: true,
      tailscale: false,
      public: false,
    });

    simulatedRemoteIp = '127.0.0.1';
    assert.equal((await probeInfo(port)).status, 200);
    const proxiedPublic = await probeInfo(port, 'mesh.example.com:8787');
    assert.equal(proxiedPublic.status, 403);
    assert.equal(proxiedPublic.body['error'], 'inbound_scope_denied');

    simulatedRemoteIp = '100.64.12.34';
    const tsDenied = await probeInfo(port);
    assert.equal(tsDenied.status, 403);
    assert.equal(tsDenied.body['error'], 'inbound_scope_denied');
    assert.equal(await probeWsUpgradeStatus(port, '/mesh/v1/peer'), 403);
    assert.equal(await probeWsUpgradeStatus(port, '/mesh/v1/relay'), 403);

    simulatedRemoteIp = '203.0.113.77';
    const pubDenied = await probeInfo(port);
    assert.equal(pubDenied.status, 403);
    assert.equal(pubDenied.body['error'], 'inbound_scope_denied');
    assert.equal(await probeWsUpgradeStatus(port, '/mesh/v1/peer'), 403);

    // 2. Enable Tailscale with explicit device MagicDNS domain
    const afterTs = await nodeA.updateConnectionAddresses({
      allowLan: true,
      allowTailscale: true,
      tailscaleAddress: 'addr-center.tail123.ts.net',
      allowPublic: false,
    });
    const portAfterTs = afterTs.listenPort!;
    // Root CA SPKI pin MUST remain unchanged
    assert.equal(afterTs.caFingerprint, originalPin);
    assert.ok(afterTs.centerEndpoints.includes(`https://addr-center.tail123.ts.net:${portAfterTs}`));

    const leafTs = new crypto.X509Certificate(nodeA.center!.currentLeafCertPem);
    assert.ok(leafTs.subjectAltName?.includes('DNS:addr-center.tail123.ts.net'));

    const pairTs = await nodeA.startPersonalPairing({ withLanShortCode: true, enableMdns: false });
    const decodedPairTs = decodePersonalPairingUri(pairTs.pairUri);
    assert.ok(decodedPairTs.endpoints.includes(`https://addr-center.tail123.ts.net:${portAfterTs}`));

    simulatedRemoteIp = '100.64.12.34';
    assert.equal((await probeInfo(portAfterTs)).status, 200);
    simulatedRemoteIp = '203.0.113.77';
    assert.equal((await probeInfo(portAfterTs)).status, 403);

    // 3. Enable Public with explicit domain:port
    const afterPub = await nodeA.updateConnectionAddresses({
      allowLan: true,
      allowTailscale: true,
      tailscaleAddress: '100.64.1.10',
      allowPublic: true,
      publicAddress: 'mesh.example.com:9443',
    });
    const portAfterPub = afterPub.listenPort!;
    assert.equal(afterPub.caFingerprint, originalPin);
    assert.ok(afterPub.centerEndpoints.includes(`https://100.64.1.10:${portAfterPub}`));
    assert.ok(afterPub.centerEndpoints.includes('https://mesh.example.com:9443'));

    const leafPub = new crypto.X509Certificate(nodeA.center!.currentLeafCertPem);
    assert.ok(leafPub.subjectAltName?.includes('IP Address:100.64.1.10'));
    assert.ok(leafPub.subjectAltName?.includes('DNS:mesh.example.com'));

    simulatedRemoteIp = '203.0.113.77';
    assert.equal((await probeInfo(portAfterPub)).status, 200);

    // 4. Reset back to LAN-only -> Tailscale & Public are immediately rejected again
    const afterReset = await nodeA.updateConnectionAddresses({
      allowLan: true,
      allowTailscale: false,
      allowPublic: false,
    });
    const portAfterReset = afterReset.listenPort!;
    simulatedRemoteIp = '100.64.12.34';
    assert.equal((await probeInfo(portAfterReset)).status, 403);
    simulatedRemoteIp = '203.0.113.77';
    assert.equal((await probeInfo(portAfterReset)).status, 403);
    simulatedRemoteIp = '192.168.1.88';
    assert.equal((await probeInfo(portAfterReset)).status, 200);
  } finally {
    await nodeA.stop();
    nodeA.close();
    fs.rmSync(dirA, { recursive: true, force: true });
  }
});
