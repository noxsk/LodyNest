import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  authorizeMeshRequest,
  classifyMeshJoinInput,
  computeMeshStateDigest,
  createDevicePossessionProof,
  createHighWaterMark,
  createRecoveryKit,
  createSignedInviteOffer,
  createSpake2Peer,
  CROSS_ACCOUNT_FRESHNESS_LIMIT_MS,
  decodeCanonicalCbor,
  decodePersonalPairingUri,
  decodeTeamInviteUri,
  derivePairingKeys,
  encodeCanonicalCbor,
  encodePersonalPairingUri,
  encodeTeamInviteUri,
  generateDeviceKeyBundle,
  generateLanShortCode,
  generatePairSecret,
  generateSessionReplicaKey,
  hashAccountPassword,
  MESH_DEFAULT_PORT,
  MeshOpTag,
  openAead,
  openFromDeviceSecretBundle,
  openPairingMessage,
  openRecoveryKit,
  openReplicaAttachment,
  openReplicaHistoryChunk,
  openReplicaMetaCard,
  OWNER_OUTAGE_EXECUTION_LIMIT_MS,
  OWNER_OUTAGE_READ_LIMIT_MS,
  reconcileRecoveryLog,
  resolveAuthorizedReplicaRecipientDevices,
  rotateSessionReplicaKey,
  sealAead,
  sealPairingMessage,
  sealReplicaAttachment,
  sealReplicaHistoryChunk,
  sealReplicaMetaCard,
  sealToDevicePublicBundle,
  ShortCodeAttemptGuard,
  signControlRecord,
  signControlRecordAsCenter,
  signPrimaryFreshnessLease,
  unwrapSessionKeyEnvelope,
  verifyAccountPassword,
  verifyControlLog,
  verifyPrimaryFreshnessLease,
  wrapSessionKeyForDevice,
  type MeshGrant,
  type SignedControlRecord,
} from '../src/index.ts';

function createGenesisFixture(mode: 'personal' | 'team') {
  const ownerDev = generateDeviceKeyBundle();
  const centerDev = generateDeviceKeyBundle();
  const proof = createDevicePossessionProof({
    networkId: 'genesis',
    accountId: 'acc_owner',
    secretBundle: ownerDev,
  });
  const genesis = signControlRecord({
    seq: 0,
    prevHash: '0'.repeat(64),
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.Genesis,
      payload: {
        networkName: 'Alpha Mesh',
        networkMode: mode,
        ownerAccountId: 'acc_owner',
        ownerMembershipId: 'mem_owner_1',
        ownerDisplayName: 'Alice',
        ownerDeviceName: 'Alice MacBook',
        ownerDeviceBundle: ownerDev.publicBundle,
        ownerDeviceProof: proof,
        centerPublicKey: centerDev.publicBundle.signPk,
        centerDeviceId: centerDev.deviceId,
        centerEndpoints: [`https://127.0.0.1:${MESH_DEFAULT_PORT}`],
        createdAt: 1_700_000_000_000,
      },
    },
    signerSecret: ownerDev,
  });
  const state = verifyControlLog([genesis]);
  return { ownerDev, centerDev, genesis, state };
}

test('canonical CBOR rejects non-canonical integers, unsorted keys, and trailing bytes', () => {
  const encoded = encodeCanonicalCbor({ b: 2, a: 1, bin: new Uint8Array([1, 2, 3]) });
  const decoded = decodeCanonicalCbor(encoded) as Record<string, unknown>;
  assert.equal(decoded.a, 1);
  assert.equal(decoded.b, 2);
  assert.deepEqual(decoded.bin, new Uint8Array([1, 2, 3]));

  // Trailing byte rejected
  assert.throws(() => decodeCanonicalCbor(Buffer.concat([encoded, Buffer.from([0x00])])));
  // Non-canonical 1-byte uint (value 5 encoded as 0x18 0x05 instead of 0x05)
  assert.throws(() => decodeCanonicalCbor(new Uint8Array([0x18, 0x05])));
  // Unsorted map keys ("b" before "a")
  const unsorted = new Uint8Array([0xa2, 0x61, 0x62, 0x01, 0x61, 0x61, 0x02]);
  assert.throws(() => decodeCanonicalCbor(unsorted));
});

test('hybrid PQ KEM, password hashing, and Recovery Kit round-trip & reject tampering', () => {
  const dev = generateDeviceKeyBundle();
  const aad = Buffer.from('test-aad');
  const secretMsg = Buffer.from('super-secret-k-session-material');
  const env = sealToDevicePublicBundle(dev.publicBundle, secretMsg, aad);
  assert.equal(env.suite, 'mlkem768-x25519-v1');
  const opened = openFromDeviceSecretBundle(dev, env, aad);
  assert.deepEqual(opened, secretMsg);
  assert.throws(() => openFromDeviceSecretBundle(dev, env, Buffer.from('wrong-aad')));

  const hash = hashAccountPassword('Correct-Horse-Battery-Staple!');
  assert.equal(verifyAccountPassword('Correct-Horse-Battery-Staple!', hash), true);
  assert.equal(verifyAccountPassword('Wrong-Password-123!', hash), false);

  const kit = createRecoveryKit({
    networkId: 'net_1',
    accountId: 'acc_alice',
    passphrase: 'long-recovery-passphrase-2026',
    payload: Buffer.from(JSON.stringify({ recoveryKey: 'ok' })),
  });
  assert.deepEqual(
    JSON.parse(openRecoveryKit(kit, 'long-recovery-passphrase-2026').toString('utf8')),
    { recoveryKey: 'ok' }
  );
  assert.throws(() => openRecoveryKit(kit, 'wrong-recovery-passphrase-2026'));
});

test('SPAKE2 LAN short-code exchange derives matching key, detects wrong code/MITM, and locks out after 3 failures', () => {
  const code = generateLanShortCode();
  const context = 'net_abc|tlsA|tlsB';
  const a = createSpake2Peer({ role: 'A', password: code, context, idA: 'devA', idB: 'devB' });
  const b = createSpake2Peer({ role: 'B', password: code, context, idA: 'devA', idB: 'devB' });
  const resA = a.finish(b.outboundMessage);
  const resB = b.finish(a.outboundMessage);

  assert.deepEqual(resA.sharedKey, resB.sharedKey);
  assert.equal(resA.verifyPeerConfirm(resB.outboundConfirm), true);
  assert.equal(resB.verifyPeerConfirm(resA.outboundConfirm), true);

  // Wrong short code fails confirmation
  const badB = createSpake2Peer({
    role: 'B',
    password: 'ZZZZ-ZZZZ',
    context,
    idA: 'devA',
    idB: 'devB',
  });
  const resA2 = a.finish(badB.outboundMessage);
  const resBadB = badB.finish(a.outboundMessage);
  assert.notDeepEqual(resA2.sharedKey, resBadB.sharedKey);
  assert.equal(resA2.verifyPeerConfirm(resBadB.outboundConfirm), false);

  // Hard 3-attempt circuit breaker
  const guard = new ShortCodeAttemptGuard(3);
  assert.equal(guard.recordFailure().locked, false);
  assert.equal(guard.recordFailure().locked, false);
  const third = guard.recordFailure();
  assert.equal(third.locked, true);
  assert.equal(third.remaining, 0);
  assert.equal(guard.isLocked, true);
});

test('pairing URI, team invite URI, LAN short code, and legacy bootstrap URI classify cleanly and blind relay', () => {
  const pairSecret = generatePairSecret();
  const networkId = 'a'.repeat(64);
  const keys = derivePairingKeys(pairSecret, networkId);
  const sealed = sealPairingMessage(keys.requestKey, 'request', networkId, {
    deviceName: 'Studio',
  });
  assert.deepEqual(openPairingMessage(keys.requestKey, 'request', networkId, sealed), {
    deviceName: 'Studio',
  });
  // Wrong phase AAD fails
  assert.throws(() => openPairingMessage(keys.requestKey, 'approval', networkId, sealed));

  const pairUri = encodePersonalPairingUri({
    version: 1,
    pairSecret,
    networkId,
    pin: 'SPKI_PIN_123',
    endpoints: ['https://192.168.1.50:8787', 'https://100.64.0.2:8787'],
    expiresAt: Date.now() + 300_000,
    networkName: 'My Mesh',
  });
  const c1 = classifyMeshJoinInput(pairUri);
  assert.equal(c1.kind, 'personal-pair-uri');
  assert.equal(c1.ticket.pairSecret, pairSecret);
  assert.equal(c1.ticket.endpoints[0], 'https://192.168.1.50:8787');

  const inviteUri = encodeTeamInviteUri({
    version: 1,
    inviteId: 'inv_1',
    inviteSecret: 'sec_xyz',
    networkId,
    pin: 'SPKI_PIN_123',
    centerEndpoints: ['https://mesh.team.local:8787'],
    expiresAt: Date.now() + 86_400_000,
    role: 'member',
  });
  const c2 = classifyMeshJoinInput(inviteUri);
  assert.equal(c2.kind, 'team-invite-uri');
  assert.equal(c2.ticket.inviteId, 'inv_1');

  const c3 = classifyMeshJoinInput('k7m9 p4x2');
  assert.equal(c3.kind, 'lan-short-code');
  assert.equal(c3.formattedCode, 'K7M9-P4X2');

  const c4 = classifyMeshJoinInput('lodynest://v1?url=https%3A%2F%2F1.2.3.4%3A8443&ca=ABCD');
  assert.equal(c4.kind, 'legacy-bootstrap-uri');
});

test('personal -> team upgrade, SignedInviteOffer admission, grant enforcement, device generation isolation, and rejoin non-revival', () => {
  const { ownerDev, centerDev, genesis } = createGenesisFixture('personal');
  const log: SignedControlRecord[] = [genesis];
  const networkId = genesis.recordHash;

  // 1. Personal mode rejects admitting a second account before upgrade
  const bobDev = generateDeviceKeyBundle();
  const bobProof = createDevicePossessionProof({
    networkId,
    accountId: 'acc_bob',
    secretBundle: bobDev,
  });
  const illegalPersonalAdmit = signControlRecord({
    seq: 1,
    prevHash: log[log.length - 1]!.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.AdmitAccount,
      payload: {
        accountId: 'acc_bob',
        membershipId: 'mem_bob_1',
        displayName: 'Bob',
        role: 'member',
        admittedAt: 1_700_000_001_000,
      },
    },
    signerSecret: ownerDev,
  });
  assert.throws(() => verifyControlLog([...log, illegalPersonalAdmit]), /Personal mode/);

  // 2. Upgrade personal -> team in-place preserving networkId
  const teamCenterDev = generateDeviceKeyBundle();
  log.push(
    signControlRecord({
      seq: 1,
      prevHash: log[log.length - 1]!.recordHash,
      controlTerm: 1,
      op: {
        opTag: MeshOpTag.UpgradeToTeamMode,
        payload: {
          centerDeviceId: teamCenterDev.deviceId,
          centerPublicKey: teamCenterDev.publicBundle.signPk,
          centerEndpoints: ['https://center.team.local:8787'],
          upgradedAt: 1_700_000_002_000,
        },
      },
      signerSecret: ownerDev,
    })
  );

  // 3. Admit Bob offline using Owner's pre-signed SignedInviteOffer submitted by Center
  const offer = createSignedInviteOffer({
    inviteId: 'inv_bob_1',
    networkId,
    role: 'member',
    maxUses: 1,
    expiresAt: 1_700_000_100_000,
    approvalMode: 'signed-offer',
    targetEmail: 'bob@team.local',
    issuerSecret: ownerDev,
  });
  log.push(
    signControlRecordAsCenter({
      seq: 2,
      prevHash: log[log.length - 1]!.recordHash,
      controlTerm: 1,
      op: {
        opTag: MeshOpTag.AdmitAccount,
        payload: {
          accountId: 'acc_bob',
          membershipId: 'mem_bob_1',
          displayName: 'Bob',
          email: 'bob@team.local',
          role: 'member',
          initialDevice: {
            deviceName: 'Bob Laptop',
            deviceClass: 'personal',
            bundle: bobDev.publicBundle,
            proof: bobProof,
          },
          inviteOffer: offer,
          admittedAt: 1_700_000_010_000,
        },
      },
      centerDeviceId: teamCenterDev.deviceId,
      centerPrivateKeyPkcs8: teamCenterDev.signSkPkcs8,
    })
  );

  // 4. Center CANNOT forge a MeshGrant on Alice's behalf
  const grantToBob: MeshGrant = {
    grantId: 'grant_1',
    grantVersion: 1,
    networkId,
    ownerAccountId: 'acc_owner',
    ownerMembershipId: 'mem_owner_1',
    sourceDeviceId: ownerDev.deviceId,
    sourceGeneration: ownerDev.deviceId,
    granteeAccountId: 'acc_bob',
    granteeMembershipId: 'mem_bob_1',
    scope: { kind: 'session', workspaceId: 'lw_alice', sessionId: 'sess_1' },
    capabilities: {
      read: true,
      propose: false,
      execute: false,
      executeToolPolicy: 'owner-approve-sensitive',
      hostTerminal: false,
      hostFiles: false,
    },
    transportPolicy: 'relay-only',
    revoked: false,
  };
  // Even if Center attempts to sign grant -> rejected
  assert.throws(() => {
    const forged = signControlRecord({
      seq: 3,
      prevHash: log[log.length - 1]!.recordHash,
      controlTerm: 1,
      op: { opTag: MeshOpTag.UpsertGrant, payload: { grant: grantToBob, updatedAt: 1_700_000_020_000 } },
      signerSecret: teamCenterDev,
    });
    verifyControlLog([...log, forged]);
  }, /Center device cannot sign/);

  // 5. Alice signs grant_1 for sess_1 read-only + relay-only
  log.push(
    signControlRecord({
      seq: 3,
      prevHash: log[log.length - 1]!.recordHash,
      controlTerm: 1,
      op: { opTag: MeshOpTag.UpsertGrant, payload: { grant: grantToBob, updatedAt: 1_700_000_020_000 } },
      signerSecret: ownerDev,
    })
  );
  const stateActive = verifyControlLog(log);

  // Primary freshness lease verified (Standby or wrong nonce rejected)
  const nonce = crypto.randomBytes(16).toString('hex');
  const lease = signPrimaryFreshnessLease({
    networkId,
    controlTerm: 1,
    latestCommitSeq: stateActive.latestSeq,
    latestHeadHash: stateActive.headHash,
    clientNonce: nonce,
    serverTimeHint: 1_700_000_025_000,
    centerPrivateKeyPkcs8: teamCenterDev.signSkPkcs8,
  });
  assert.equal(
    verifyPrimaryFreshnessLease({ lease, state: stateActive, expectedClientNonce: nonce }),
    true
  );
  assert.equal(
    verifyPrimaryFreshnessLease({ lease, state: stateActive, expectedClientNonce: 'wrong-nonce' }),
    false
  );
  // Standby key cannot mint valid primary freshness lease
  const standbyLease = signPrimaryFreshnessLease({
    networkId,
    controlTerm: 1,
    latestCommitSeq: stateActive.latestSeq,
    latestHeadHash: stateActive.headHash,
    clientNonce: nonce,
    serverTimeHint: 1_700_000_025_000,
    centerPrivateKeyPkcs8: centerDev.signSkPkcs8, // old / standby key
  });
  assert.equal(
    verifyPrimaryFreshnessLease({ lease: standbyLease, state: stateActive, expectedClientNonce: nonce }),
    false
  );

  const bootId = 'boot_1';
  const anchor = {
    controlTerm: 1,
    commitSeq: stateActive.latestSeq,
    startedAt: { wallMs: 1_000_000, monotonicMs: 10_000 },
    bootId,
  };
  const hostPolicy = {
    blockedDeviceIds: new Set<string>(),
    allowRemoteTerminal: false,
    allowRemoteFiles: false,
  };

  // Bob can read sess_1 within 15 min, gets relay-only policy
  const rRead = authorizeMeshRequest({
    state: stateActive,
    hostDeviceId: ownerDev.deviceId,
    requesterDeviceId: bobDev.deviceId,
    workspaceId: 'lw_alice',
    sessionId: 'sess_1',
    action: 'read',
    freshnessAnchor: anchor,
    now: { wallMs: 1_000_000 + 60_000, monotonicMs: 10_000 + 60_000 },
    currentBootId: bootId,
    hostPolicy,
  });
  assert.equal(rRead.allowed, true);
  assert.equal(rRead.effectiveTransportPolicy, 'relay-only');

  // Bob CANNOT read sess_2 (ungranted) or execute sess_1
  assert.equal(
    authorizeMeshRequest({
      state: stateActive,
      hostDeviceId: ownerDev.deviceId,
      requesterDeviceId: bobDev.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_2',
      action: 'read',
      freshnessAnchor: anchor,
      now: { wallMs: 1_000_000 + 60_000, monotonicMs: 10_000 + 60_000 },
      currentBootId: bootId,
      hostPolicy,
    }).reason,
    'no_matching_grant'
  );
  assert.equal(
    authorizeMeshRequest({
      state: stateActive,
      hostDeviceId: ownerDev.deviceId,
      requesterDeviceId: bobDev.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_1',
      action: 'execute',
      freshnessAnchor: anchor,
      now: { wallMs: 1_000_000 + 60_000, monotonicMs: 10_000 + 60_000 },
      currentBootId: bootId,
      hostPolicy,
    }).reason,
    'action_not_permitted'
  );

  // After 15 minutes hard cap, cross-account access expires
  assert.equal(
    authorizeMeshRequest({
      state: stateActive,
      hostDeviceId: ownerDev.deviceId,
      requesterDeviceId: bobDev.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_1',
      action: 'read',
      freshnessAnchor: anchor,
      now: {
        wallMs: 1_000_000 + CROSS_ACCOUNT_FRESHNESS_LIMIT_MS,
        monotonicMs: 10_000 + CROSS_ACCOUNT_FRESHNESS_LIMIT_MS,
      },
      currentBootId: bootId,
      hostPolicy,
    }).reason,
    'freshness_expired'
  );

  // 6. Remove Bob, then Bob rejoins with a new membershipId -> old grant MUST NOT revive!
  log.push(
    signControlRecord({
      seq: 4,
      prevHash: log[log.length - 1]!.recordHash,
      controlTerm: 1,
      op: {
        opTag: MeshOpTag.RemoveAccount,
        payload: { accountId: 'acc_bob', membershipId: 'mem_bob_1', removedAt: 1_700_000_030_000 },
      },
      signerSecret: ownerDev,
    })
  );
  const bobDev2 = generateDeviceKeyBundle();
  log.push(
    signControlRecord({
      seq: 5,
      prevHash: log[log.length - 1]!.recordHash,
      controlTerm: 1,
      op: {
        opTag: MeshOpTag.AdmitAccount,
        payload: {
          accountId: 'acc_bob',
          membershipId: 'mem_bob_2',
          displayName: 'Bob Rejoined',
          email: 'bob@team.local',
          role: 'member',
          initialDevice: {
            deviceName: 'Bob Laptop 2',
            deviceClass: 'personal',
            bundle: bobDev2.publicBundle,
            proof: createDevicePossessionProof({
              networkId,
              accountId: 'acc_bob',
              secretBundle: bobDev2,
            }),
          },
          admittedAt: 1_700_000_040_000,
        },
      },
      signerSecret: ownerDev,
    })
  );
  const stateRejoined = verifyControlLog(log);
  assert.equal(
    authorizeMeshRequest({
      state: stateRejoined,
      hostDeviceId: ownerDev.deviceId,
      requesterDeviceId: bobDev2.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_1',
      action: 'read',
      freshnessAnchor: { ...anchor, commitSeq: stateRejoined.latestSeq },
      now: { wallMs: 1_000_000 + 10_000, monotonicMs: 10_000 + 10_000 },
      currentBootId: bootId,
      hostPolicy,
    }).reason,
    'no_matching_grant'
  );
});

test('same-account outage windows (4h exec / 24h read), unilateral local block, and executionEpoch fencing', () => {
  const { ownerDev, genesis } = createGenesisFixture('personal');
  const networkId = genesis.recordHash;
  const aliceB = generateDeviceKeyBundle();
  const bindB = signControlRecord({
    seq: 1,
    prevHash: genesis.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.BindDevice,
      payload: {
        accountId: 'acc_owner',
        membershipId: 'mem_owner_1',
        deviceName: 'Alice Desktop',
        deviceClass: 'personal',
        bundle: aliceB.publicBundle,
        proof: createDevicePossessionProof({
          networkId,
          accountId: 'acc_owner',
          secretBundle: aliceB,
        }),
        boundAt: 1_700_000_005_000,
      },
    },
    signerSecret: ownerDev,
  });
  const migrate = signControlRecord({
    seq: 2,
    prevHash: bindB.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.TransferExecutionOwner,
      payload: {
        workspaceId: 'lw_alice',
        sessionId: 'sess_1',
        fromDeviceId: ownerDev.deviceId,
        toDeviceId: aliceB.deviceId,
        executionEpoch: 1,
        transferredAt: 1_700_000_010_000,
      },
    },
    signerSecret: ownerDev,
  });
  const state = verifyControlLog([genesis, bindB, migrate]);
  const bootId = 'boot_a';
  const anchor = {
    controlTerm: 1,
    commitSeq: state.latestSeq,
    startedAt: { wallMs: 1_000_000, monotonicMs: 5_000 },
    bootId,
  };
  const policy = {
    blockedDeviceIds: new Set<string>(),
    allowRemoteTerminal: false,
    allowRemoteFiles: false,
  };

  // At +5h: owner read still allowed (<24h), owner execute rejected (>=4h)
  const plus5h = OWNER_OUTAGE_EXECUTION_LIMIT_MS + 60_000;
  assert.equal(
    authorizeMeshRequest({
      state,
      hostDeviceId: aliceB.deviceId,
      requesterDeviceId: ownerDev.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_1',
      action: 'read',
      freshnessAnchor: anchor,
      now: { wallMs: 1_000_000 + plus5h, monotonicMs: 5_000 + plus5h },
      currentBootId: bootId,
      hostPolicy: policy,
    }).allowed,
    true
  );
  assert.equal(
    authorizeMeshRequest({
      state,
      hostDeviceId: aliceB.deviceId,
      requesterDeviceId: ownerDev.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_1',
      action: 'execute',
      freshnessAnchor: anchor,
      now: { wallMs: 1_000_000 + plus5h, monotonicMs: 5_000 + plus5h },
      currentBootId: bootId,
      hostPolicy: policy,
    }).reason,
    'freshness_expired'
  );
  // At +24h: owner read also expires
  assert.equal(
    authorizeMeshRequest({
      state,
      hostDeviceId: aliceB.deviceId,
      requesterDeviceId: ownerDev.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_1',
      action: 'read',
      freshnessAnchor: anchor,
      now: {
        wallMs: 1_000_000 + OWNER_OUTAGE_READ_LIMIT_MS,
        monotonicMs: 5_000 + OWNER_OUTAGE_READ_LIMIT_MS,
      },
      currentBootId: bootId,
      hostPolicy: policy,
    }).reason,
    'freshness_expired'
  );

  // Old execution host (ownerDev) is fenced after migration to aliceB
  assert.equal(
    authorizeMeshRequest({
      state,
      hostDeviceId: ownerDev.deviceId,
      requesterDeviceId: aliceB.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_1',
      action: 'execute',
      freshnessAnchor: anchor,
      now: { wallMs: 1_000_000 + 1_000, monotonicMs: 5_000 + 1_000 },
      currentBootId: bootId,
      hostPolicy: policy,
    }).reason,
    'execution_epoch_stale'
  );

  // Unilateral emergency local block immediately blocks even same-account peer
  assert.equal(
    authorizeMeshRequest({
      state,
      hostDeviceId: aliceB.deviceId,
      requesterDeviceId: ownerDev.deviceId,
      workspaceId: 'lw_alice',
      sessionId: 'sess_1',
      action: 'read',
      freshnessAnchor: anchor,
      now: { wallMs: 1_000_000 + 1_000, monotonicMs: 5_000 + 1_000 },
      currentBootId: bootId,
      hostPolicy: { ...policy, blockedDeviceIds: new Set([ownerDev.deviceId]) },
    }).reason,
    'peer_locally_blocked'
  );
});

test('backup restore reconciles missing revocations, rotates controlTerm, and blocks split-brain old Center', () => {
  const { ownerDev, genesis } = createGenesisFixture('team');
  const networkId = genesis.recordHash;
  const aliceB = generateDeviceKeyBundle();
  const bindB = signControlRecord({
    seq: 1,
    prevHash: genesis.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.BindDevice,
      payload: {
        accountId: 'acc_owner',
        membershipId: 'mem_owner_1',
        deviceName: 'Alice 2',
        deviceClass: 'personal',
        bundle: aliceB.publicBundle,
        proof: createDevicePossessionProof({
          networkId,
          accountId: 'acc_owner',
          secretBundle: aliceB,
        }),
        boundAt: 1_700_000_005_000,
      },
    },
    signerSecret: ownerDev,
  });
  const backupLog = [genesis, bindB];

  // After backup was taken, aliceB was revoked on primary Center before disk loss
  const revokeB = signControlRecord({
    seq: 2,
    prevHash: bindB.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.RevokeDevice,
      payload: { accountId: 'acc_owner', deviceId: aliceB.deviceId, revokedAt: 1_700_000_010_000 },
    },
    signerSecret: ownerDev,
  });
  const peerLog = [genesis, bindB, revokeB];
  const peerHighWater = createHighWaterMark(verifyControlLog(peerLog));

  // Naively restoring lagging backupLog fails high-water anti-rollback check!
  assert.throws(() => verifyControlLog(backupLog, peerHighWater), /rolled back/);

  // Reconcile backupLog with peerLog, then rotateCenterTerm to term=2
  const reconciled = reconcileRecoveryLog({ backupRecords: backupLog, peerLogs: [peerLog] });
  assert.ok(reconciled.allRevokedDeviceIds.includes(aliceB.deviceId));
  const newCenter = generateDeviceKeyBundle();
  const rotateRec = signControlRecord({
    seq: reconciled.mergedRecords.length,
    prevHash: reconciled.mergedRecords[reconciled.mergedRecords.length - 1]!.recordHash,
    controlTerm: 2,
    op: {
      opTag: MeshOpTag.RotateCenterTerm,
      payload: {
        newControlTerm: 2,
        newCenterDeviceId: newCenter.deviceId,
        newCenterPublicKey: newCenter.publicBundle.signPk,
        newCenterEndpoints: ['https://center2.team.local:8787'],
        minCommitSeq: reconciled.mergedState.latestSeq,
        reassertedRevokedDeviceIds: reconciled.allRevokedDeviceIds,
        reassertedRemovedMembershipIds: reconciled.allRemovedMembershipIds,
        reassertedRevokedGrantIds: reconciled.allRevokedGrantIds,
        rotatedAt: 1_700_000_020_000,
      },
    },
    signerSecret: ownerDev,
  });
  const recoveredLog = [...reconciled.mergedRecords, rotateRec];
  const recoveredState = verifyControlLog(recoveredLog, peerHighWater);
  assert.equal(recoveredState.controlTerm, 2);
  assert.equal(recoveredState.revokedDeviceIds.has(aliceB.deviceId), true);

  // Old split-brain Center record still carrying controlTerm=1 is rejected!
  const staleTermRecord = signControlRecord({
    seq: recoveredLog.length,
    prevHash: rotateRec.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.Checkpoint,
      payload: {
        atSeq: recoveredState.latestSeq,
        stateDigest: computeMeshStateDigest(recoveredState),
        createdAt: 1_700_000_030_000,
      },
    },
    signerSecret: ownerDev,
  });
  assert.throws(() => verifyControlLog([...recoveredLog, staleTermRecord]), /term 1, expected active term 2/);
});

test('K_session per-session encrypted replica isolates sessions and rotates keys on revocation', () => {
  const { ownerDev, genesis } = createGenesisFixture('team');
  const networkId = genesis.recordHash;
  const bobDev = generateDeviceKeyBundle();
  const admitBob = signControlRecord({
    seq: 1,
    prevHash: genesis.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.AdmitAccount,
      payload: {
        accountId: 'acc_bob',
        membershipId: 'mem_bob_1',
        displayName: 'Bob',
        role: 'member',
        initialDevice: {
          deviceName: 'Bob PC',
          deviceClass: 'personal',
          bundle: bobDev.publicBundle,
          proof: createDevicePossessionProof({
            networkId,
            accountId: 'acc_bob',
            secretBundle: bobDev,
          }),
        },
        admittedAt: 1_700_000_005_000,
      },
    },
    signerSecret: ownerDev,
  });
  const grantS1 = signControlRecord({
    seq: 2,
    prevHash: admitBob.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.UpsertGrant,
      payload: {
        grant: {
          grantId: 'g_s1',
          grantVersion: 1,
          networkId,
          ownerAccountId: 'acc_owner',
          ownerMembershipId: 'mem_owner_1',
          sourceDeviceId: ownerDev.deviceId,
          sourceGeneration: ownerDev.deviceId,
          granteeAccountId: 'acc_bob',
          granteeMembershipId: 'mem_bob_1',
          scope: { kind: 'session', workspaceId: 'lw_a', sessionId: 's1' },
          capabilities: {
            read: true,
            propose: false,
            execute: false,
            executeToolPolicy: 'owner-approve-sensitive',
            hostTerminal: false,
            hostFiles: false,
          },
          transportPolicy: 'direct-or-relay',
          revoked: false,
        },
        updatedAt: 1_700_000_010_000,
      },
    },
    signerSecret: ownerDev,
  });
  const state = verifyControlLog([genesis, admitBob, grantS1]);

  // Recipient resolution: Bob is included for s1, NOT for s2
  const recS1 = resolveAuthorizedReplicaRecipientDevices({
    state,
    hostDeviceId: ownerDev.deviceId,
    workspaceId: 'lw_a',
    sessionId: 's1',
    nowWallMs: 1_700_000_015_000,
  });
  const recS2 = resolveAuthorizedReplicaRecipientDevices({
    state,
    hostDeviceId: ownerDev.deviceId,
    workspaceId: 'lw_a',
    sessionId: 's2',
    nowWallMs: 1_700_000_015_000,
  });
  assert.equal(recS1.some((d) => d.deviceId === bobDev.deviceId), true);
  assert.equal(recS2.some((d) => d.deviceId === bobDev.deviceId), false);

  // Separate K_session keys for s1 and s2
  const kS1 = generateSessionReplicaKey({ networkId, workspaceId: 'lw_a', sessionId: 's1' });
  const kS2 = generateSessionReplicaKey({ networkId, workspaceId: 'lw_a', sessionId: 's2' });

  const envForBobS1 = wrapSessionKeyForDevice({
    sessionKey: kS1,
    recipientDeviceId: bobDev.deviceId,
    recipientBundle: bobDev.publicBundle,
    senderSecret: ownerDev,
  });
  const bobK1 = unwrapSessionKeyEnvelope({
    wrapped: envForBobS1,
    recipientSecret: bobDev,
    senderSignPk: ownerDev.publicBundle.signPk,
  });

  const metaS1 = sealReplicaMetaCard({
    sessionKey: kS1,
    card: {
      workspaceId: 'lw_a',
      workspaceDisplayName: 'Alice Local',
      sessionId: 's1',
      title: 'Shared Session 1',
      hostDeviceId: ownerDev.deviceId,
      executionEpoch: 0,
      updatedAt: 1_700_000_020_000,
      attachmentIds: ['att_1'],
    },
    seq: 1,
    senderSecret: ownerDev,
  });
  const metaS2 = sealReplicaMetaCard({
    sessionKey: kS2,
    card: {
      workspaceId: 'lw_a',
      workspaceDisplayName: 'Alice Local',
      sessionId: 's2',
      title: 'TOP SECRET SESSION 2',
      hostDeviceId: ownerDev.deviceId,
      executionEpoch: 0,
      updatedAt: 1_700_000_020_000,
      attachmentIds: [],
    },
    seq: 1,
    senderSecret: ownerDev,
  });

  // Bob decrypts s1 meta-card, chunk, and attachment
  assert.equal(
    openReplicaMetaCard({ record: metaS1, sessionKey: bobK1, senderSignPk: ownerDev.publicBundle.signPk }).title,
    'Shared Session 1'
  );
  // Bob CANNOT decrypt s2 meta-card with s1 key, and raw ciphertext leaks zero plaintext
  assert.throws(() =>
    openReplicaMetaCard({ record: metaS2, sessionKey: bobK1, senderSignPk: ownerDev.publicBundle.signPk })
  );
  assert.equal(JSON.stringify(metaS2).includes('TOP SECRET'), false);

  const att = sealReplicaAttachment({
    sessionKey: kS1,
    attachmentId: 'att_1',
    mimeType: 'text/plain',
    bytes: Buffer.from('attachment-secret-content'),
  });
  assert.equal(openReplicaAttachment({ payload: att, sessionKey: bobK1 }).toString('utf8'), 'attachment-secret-content');

  // After revocation, Alice rotates K_session to keyEpoch=2 -> Bob cannot decrypt new chunk!
  const kS1v2 = rotateSessionReplicaKey(kS1);
  const newChunk = sealReplicaHistoryChunk({
    sessionKey: kS1v2,
    chunkBytes: Buffer.from('post-revocation-turn'),
    seq: 2,
    senderSecret: ownerDev,
  });
  assert.throws(() =>
    openReplicaHistoryChunk({ record: newChunk, sessionKey: bobK1, senderSignPk: ownerDev.publicBundle.signPk })
  );
  assert.equal(
    openReplicaHistoryChunk({ record: newChunk, sessionKey: kS1v2, senderSignPk: ownerDev.publicBundle.signPk }).toString('utf8'),
    'post-revocation-turn'
  );
});

test('Security regressions: empty-plaintext AEAD, scrypt default & KDF DoS bounds, pairing pin enforcement, ledger Checkpoint/TransferExecutionOwner/fork-HWM, signed attachments', async () => {
  // 1. Empty plaintext AEAD round-trip + unknown alg rejection
  const key = crypto.randomBytes(32);
  const emptyBox = sealAead(key, Buffer.alloc(0), Buffer.from('aad'));
  assert.equal(emptyBox.ciphertext, '');
  assert.equal(openAead(key, emptyBox, Buffer.from('aad')).length, 0);
  assert.throws(
    () => openAead(key, { ...emptyBox, alg: 'none' as unknown as 'aes-256-gcm' }),
    /Unsupported AEAD algorithm/
  );

  // 2. Password hashing defaults to scrypt (portable across Node/Electron) and rejects DoS parameters
  const hashed = await hashAccountPassword('StrongPass!2026');
  assert.ok(hashed.startsWith('scrypt$'));
  assert.equal(await verifyAccountPassword('StrongPass!2026', hashed), true);
  assert.equal(await verifyAccountPassword('wrong', hashed), false);
  // Excessive scrypt cost N=2^24 must be rejected without OOM
  assert.equal(await verifyAccountPassword('x', 'scrypt$16777216$8$1$AAAA$BBBB'), false);

  // 3. Pairing URI enforces non-empty TLS pin and valid https endpoints
  assert.throws(
    () =>
      encodePersonalPairingUri({
        networkId: 'a'.repeat(64),
        endpoints: ['https://127.0.0.1:8787'],
        pin: '',
        pairSecret: generatePairSecret(),
        expiresAt: Date.now() + 60_000,
      }),
    /pin/i
  );
  assert.throws(
    () =>
      encodePersonalPairingUri({
        networkId: 'a'.repeat(64),
        endpoints: ['http://127.0.0.1:8787'],
        pin: 'PIN12345678',
        pairSecret: generatePairSecret(),
        expiresAt: Date.now() + 60_000,
      }),
    /https/i
  );
  const validPairUri = encodePersonalPairingUri({
    networkId: 'a'.repeat(64),
    endpoints: ['https://127.0.0.1:8787'],
    pin: 'PIN12345678',
    pairSecret: generatePairSecret(),
    expiresAt: Date.now() + 60_000,
    accountId: 'acc_owner',
  });
  assert.equal(decodePersonalPairingUri(validPairUri).accountId, 'acc_owner');
  assert.throws(
    () =>
      encodeTeamInviteUri({
        networkId: 'a'.repeat(64),
        endpoints: ['https://127.0.0.1:8787'],
        pin: 'short',
        inviteId: 'inv_1',
        inviteSecret: generatePairSecret(),
        expiresAt: Date.now() + 60_000,
      }),
    /pin/i
  );

  // 4. Ledger: revoked device cannot sign Checkpoint; non-holder cannot hijack TransferExecutionOwner; forked longer log rejected by high-water mark
  const { ownerDev, centerDev, genesis } = createGenesisFixture('team');
  const networkId = genesis.recordHash;
  const bobDev = generateDeviceKeyBundle();
  const bobProof = createDevicePossessionProof({
    networkId,
    accountId: 'acc_bob',
    secretBundle: bobDev,
  });
  const rec1 = signControlRecord({
    seq: 1,
    prevHash: genesis.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.AdmitAccount,
      payload: {
        accountId: 'acc_bob',
        membershipId: 'mem_bob_1',
        displayName: 'Bob',
        role: 'member',
        initialDevice: {
          deviceName: 'Bob Laptop',
          deviceClass: 'personal',
          bundle: bobDev.publicBundle,
          proof: bobProof,
        },
        admittedAt: 1_700_000_005_000,
      },
    },
    signerSecret: ownerDev,
  });

  // Member Bob attempting TransferExecutionOwner from Alice's device MUST be rejected
  const hijackRec = signControlRecord({
    seq: 2,
    prevHash: rec1.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.TransferExecutionOwner,
      payload: {
        workspaceId: 'lw_alice',
        sessionId: 'sess_1',
        fromDeviceId: ownerDev.deviceId,
        toDeviceId: bobDev.deviceId,
        newEpoch: 1,
        transferredAt: 1_700_000_007_000,
      },
    },
    signerSecret: bobDev,
  });
  assert.throws(
    () => verifyControlLog([genesis, rec1, hijackRec]),
    /Source execution host must belong to the signer account/
  );

  // Revoked device attempting to sign Checkpoint MUST be rejected
  const revokeBob = signControlRecord({
    seq: 2,
    prevHash: rec1.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.RevokeDevice,
      payload: {
        accountId: 'acc_bob',
        deviceId: bobDev.deviceId,
        revokedAt: 1_700_000_008_000,
        reason: 'lost',
      },
    },
    signerSecret: ownerDev,
  });
  const baseLog = [genesis, rec1, revokeBob];
  const baseState = verifyControlLog(baseLog);
  const badCheckpoint = signControlRecord({
    seq: 3,
    prevHash: revokeBob.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.Checkpoint,
      payload: {
        atSeq: 2,
        stateDigest: computeMeshStateDigest(baseState),
        createdAt: 1_700_000_009_000,
      },
    },
    signerSecret: bobDev,
  });
  assert.throws(() => verifyControlLog([...baseLog, badCheckpoint]), /revoked|active|Checkpoint/i);

  // Longer forked log that alters recordHash at highWater.highestSeq MUST be rejected
  const hwm = createHighWaterMark(baseState);
  const altRec2 = signControlRecord({
    seq: 2,
    prevHash: rec1.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.Checkpoint,
      payload: {
        atSeq: 1,
        stateDigest: computeMeshStateDigest(verifyControlLog([genesis, rec1])),
        createdAt: 1_700_000_008_500,
      },
    },
    signerSecret: ownerDev,
  });
  const altRec3 = signControlRecord({
    seq: 3,
    prevHash: altRec2.recordHash,
    controlTerm: 1,
    op: {
      opTag: MeshOpTag.Checkpoint,
      payload: {
        atSeq: 2,
        stateDigest: computeMeshStateDigest(verifyControlLog([genesis, rec1, altRec2])),
        createdAt: 1_700_000_009_500,
      },
    },
    signerSecret: ownerDev,
  });
  assert.throws(
    () => verifyControlLog([genesis, rec1, altRec2, altRec3], hwm),
    /fork|equivocation|mismatch/i
  );

  // Freshness lease with wrong controlTerm MUST be rejected
  const wrongTermLease = signPrimaryFreshnessLease({
    networkId,
    controlTerm: 99,
    latestCommitSeq: baseState.latestSeq,
    latestHeadHash: baseState.headHash,
    clientNonce: 'nonce_1',
    serverTimeHint: 1_700_000_010_000,
    centerPrivateKeyPkcs8: centerDev.signSkPkcs8,
  });
  assert.equal(
    verifyPrimaryFreshnessLease({ lease: wrongTermLease, state: baseState, expectedClientNonce: 'nonce_1' }),
    false
  );

  // 5. Signed replica attachment verifies sender signature and rejects wrong signer
  const kSess = generateSessionReplicaKey(networkId, 'lw_a', 's1', 1);
  const signedAtt = sealReplicaAttachment({
    sessionKey: kSess,
    attachmentId: 'att_signed',
    mimeType: 'text/plain',
    bytes: Buffer.from('verified-attachment'),
    senderSecret: ownerDev,
  });
  assert.equal(
    openReplicaAttachment({
      payload: signedAtt,
      sessionKey: kSess,
      senderSignPk: ownerDev.publicBundle.signPk,
      requireSignature: true,
    }).toString('utf8'),
    'verified-attachment'
  );
  assert.throws(
    () =>
      openReplicaAttachment({
        payload: signedAtt,
        sessionKey: kSess,
        senderSignPk: bobDev.publicBundle.signPk,
        requireSignature: true,
      }),
    /signature/i
  );
});
