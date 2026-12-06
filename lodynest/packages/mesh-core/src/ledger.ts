import { encodeCanonicalCbor, type CborValue } from './cbor.ts';
import {
  computeDeviceId,
  sha256Hex,
  signDomainMessage,
  verifyDevicePossessionProof,
  verifyDomainMessage,
  type DevicePublicKeyBundle,
  type DeviceSecretKeyBundle,
} from './crypto.ts';

export type MeshNetworkMode = 'personal' | 'team';
export type MeshAccountRole = 'owner' | 'admin' | 'member';
export type MeshDeviceClass = 'personal' | 'headless-host' | 'browser' | 'center';
export type MeshTransportPolicy = 'direct-or-relay' | 'relay-only';
export type MeshExecuteToolPolicy = 'owner-approve-sensitive' | 'inherit-session';

export const CONTROL_RECORD_DOMAIN = 'lodynest-mesh/control-record/v1\0';
export const INVITE_OFFER_DOMAIN = 'lodynest-mesh/invite-offer/v1\0';
export const FRESHNESS_LEASE_DOMAIN = 'lodynest-mesh/freshness-lease/v1\0';

export const MeshOpTag = {
  Genesis: 0,
  UpgradeToTeamMode: 1,
  AdmitAccount: 2,
  RemoveAccount: 3,
  BindDevice: 4,
  RevokeDevice: 5,
  UpsertGrant: 6,
  TransferExecutionOwner: 7,
  RotateCenterTerm: 8,
  Checkpoint: 9,
} as const;

export type MeshOpTagValue = (typeof MeshOpTag)[keyof typeof MeshOpTag];

export type MeshGrantScope =
  | { kind: 'session'; workspaceId: string; sessionId: string }
  | { kind: 'selectedSessions'; workspaceId: string; sessionIds: string[] }
  | {
      kind: 'workspace';
      workspaceId: string;
      sessionIdsSnapshot: string[];
      includeFutureSessions: boolean;
    };

export interface MeshGrantCapabilities {
  read: boolean;
  propose: boolean;
  execute: boolean;
  executeToolPolicy: MeshExecuteToolPolicy;
  hostTerminal: boolean;
  hostFiles: boolean;
}

export interface MeshGrant {
  grantId: string;
  grantVersion: number;
  networkId: string;
  ownerAccountId: string;
  ownerMembershipId: string;
  sourceDeviceId: string;
  sourceGeneration: string;
  granteeAccountId: string;
  granteeMembershipId: string;
  scope: MeshGrantScope;
  capabilities: MeshGrantCapabilities;
  transportPolicy: MeshTransportPolicy;
  expiresAt?: number;
  revoked: boolean;
}

export interface SignedInviteOffer {
  inviteId: string;
  networkId: string;
  role: 'admin' | 'member';
  maxUses: number;
  expiresAt: number;
  approvalMode: 'signed-offer' | 'explicit';
  targetEmail?: string;
  issuerDeviceId: string;
  signature: string;
}

export interface GenesisPayload {
  networkName: string;
  networkMode: MeshNetworkMode;
  ownerAccountId: string;
  ownerMembershipId: string;
  ownerDisplayName: string;
  ownerDeviceName: string;
  ownerDeviceBundle: DevicePublicKeyBundle;
  ownerDeviceProof: { signProof: string; transportProof: string };
  centerPublicKey: string;
  centerDeviceId: string;
  centerEndpoints: string[];
  createdAt: number;
}

export interface UpgradeToTeamPayload {
  centerDeviceId: string;
  centerPublicKey: string;
  centerEndpoints: string[];
  upgradedAt: number;
}

export interface AdmitAccountPayload {
  accountId: string;
  membershipId: string;
  displayName: string;
  email?: string;
  role: 'admin' | 'member';
  /** Optional first device admitted atomically with the account. */
  initialDevice?: {
    deviceName: string;
    deviceClass: MeshDeviceClass;
    bundle: DevicePublicKeyBundle;
    proof: { signProof: string; transportProof: string };
  };
  /** Required when admitted offline via an admin pre-signed invite offer. */
  inviteOffer?: SignedInviteOffer;
  admittedAt: number;
}

export interface RemoveAccountPayload {
  accountId: string;
  membershipId: string;
  reason?: string;
  removedAt: number;
}

export interface BindDevicePayload {
  accountId: string;
  membershipId: string;
  deviceName: string;
  deviceClass: MeshDeviceClass;
  bundle: DevicePublicKeyBundle;
  proof: { signProof: string; transportProof: string };
  /** Only allowed for normal key rotation of an active device (preserves generation). */
  replacesDeviceId?: string;
  /** True when admin resets a lost-all-devices account (always starts fresh generation). */
  isAccountReset?: boolean;
  boundAt: number;
}

export interface RevokeDevicePayload {
  accountId: string;
  deviceId: string;
  reason?: string;
  revokedAt: number;
}

export interface UpsertGrantPayload {
  grant: MeshGrant;
  updatedAt: number;
}

export interface TransferExecutionOwnerPayload {
  workspaceId: string;
  sessionId: string;
  fromDeviceId: string;
  toDeviceId: string;
  executionEpoch: number;
  continuedSessionId?: string;
  transferredAt: number;
}

export interface RotateCenterTermPayload {
  newControlTerm: number;
  newCenterDeviceId: string;
  newCenterPublicKey: string;
  newCenterEndpoints: string[];
  minCommitSeq: number;
  /** Merged revocation sets reasserted during recovery failover so revocations never regress. */
  reassertedRevokedDeviceIds?: string[];
  reassertedRemovedMembershipIds?: string[];
  reassertedRevokedGrantIds?: string[];
  rotatedAt: number;
}

export interface CheckpointPayload {
  stateDigest: string;
  atSeq: number;
  createdAt: number;
  ownerSignerDeviceId?: string;
  ownerSignature?: string;
}

export type MeshControlOpPayload =
  | { opTag: 0; payload: GenesisPayload }
  | { opTag: 1; payload: UpgradeToTeamPayload }
  | { opTag: 2; payload: AdmitAccountPayload }
  | { opTag: 3; payload: RemoveAccountPayload }
  | { opTag: 4; payload: BindDevicePayload }
  | { opTag: 5; payload: RevokeDevicePayload }
  | { opTag: 6; payload: UpsertGrantPayload }
  | { opTag: 7; payload: TransferExecutionOwnerPayload }
  | { opTag: 8; payload: RotateCenterTermPayload }
  | { opTag: 9; payload: CheckpointPayload };

export interface SignedControlRecord {
  seq: number;
  prevHash: string;
  controlTerm: number;
  opTag: MeshOpTagValue;
  payload: unknown;
  signerDeviceId: string;
  signature: string;
  /** Canonical SHA-256 record hash (`computeControlRecordHash`). */
  recordHash: string;
}

export interface VerifiedAccountState {
  accountId: string;
  membershipId: string;
  displayName: string;
  email?: string;
  role: MeshAccountRole;
  active: boolean;
  admittedAt: number;
  removedAt?: number;
}

export interface VerifiedDeviceState {
  deviceId: string;
  accountId: string;
  membershipId: string;
  deviceName: string;
  deviceClass: MeshDeviceClass;
  generation: string;
  bundle: DevicePublicKeyBundle;
  active: boolean;
  boundAt: number;
  revokedAt?: number;
  replacedByDeviceId?: string;
}

export interface VerifiedExecutionOwnership {
  workspaceId: string;
  sessionId: string;
  hostDeviceId: string;
  executionEpoch: number;
  continuedSessionId?: string;
  updatedAt: number;
}

export interface VerifiedMeshState {
  networkId: string;
  networkName: string;
  networkMode: MeshNetworkMode;
  controlTerm: number;
  latestSeq: number;
  latestTimestamp: number;
  headHash: string;
  centerDeviceId: string;
  centerPublicKey: string;
  centerEndpoints: string[];
  accounts: Map<string, VerifiedAccountState>;
  /** Historical membershipInstanceId -> accountId (never overwritten on rejoin). */
  membershipHistory: Map<string, { accountId: string; active: boolean }>;
  devices: Map<string, VerifiedDeviceState>;
  grants: Map<string, MeshGrant>;
  executionOwners: Map<string, VerifiedExecutionOwnership>;
  inviteOfferUses: Map<string, number>;
  revokedDeviceIds: Set<string>;
  removedMembershipIds: Set<string>;
  revokedGrantIds: Set<string>;
}

export interface ControlHighWaterMark {
  networkId: string;
  highestTerm: number;
  highestSeq: number;
  headHash: string;
  knownRevokedDeviceIds: string[];
  knownRemovedMembershipIds: string[];
  knownRevokedGrantIds: string[];
}

export class MeshLedgerError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'MeshLedgerError';
    this.code = code;
  }
}

function asCbor(value: unknown): CborValue {
  return value as CborValue;
}

export function encodeControlRecordBody(input: {
  seq: number;
  prevHash: string;
  controlTerm: number;
  opTag: MeshOpTagValue;
  payload: unknown;
  signerDeviceId: string;
}): Uint8Array {
  return encodeCanonicalCbor(
    asCbor({
      controlTerm: input.controlTerm,
      opTag: input.opTag,
      payload: input.payload,
      prevHash: input.prevHash,
      seq: input.seq,
      signerDeviceId: input.signerDeviceId,
    })
  );
}

export function computeControlRecordHash(bodyBytes: Uint8Array): string {
  return sha256Hex(Buffer.concat([Buffer.from('lodynest-mesh/rec-hash/v1\0'), bodyBytes]));
}

export function createSignedInviteOffer(input: {
  inviteId: string;
  networkId: string;
  role: 'admin' | 'member';
  maxUses: number;
  expiresAt: number;
  approvalMode: 'signed-offer' | 'explicit';
  targetEmail?: string;
  issuerSecret: DeviceSecretKeyBundle;
}): SignedInviteOffer {
  const body = encodeCanonicalCbor(
    asCbor({
      approvalMode: input.approvalMode,
      expiresAt: input.expiresAt,
      inviteId: input.inviteId,
      issuerDeviceId: input.issuerSecret.deviceId,
      maxUses: input.maxUses,
      networkId: input.networkId,
      role: input.role,
      ...(input.targetEmail ? { targetEmail: input.targetEmail.trim().toLowerCase() } : {}),
    })
  );
  const signature = signDomainMessage(INVITE_OFFER_DOMAIN, body, input.issuerSecret.signSkPkcs8);
  return {
    inviteId: input.inviteId,
    networkId: input.networkId,
    role: input.role,
    maxUses: input.maxUses,
    expiresAt: input.expiresAt,
    approvalMode: input.approvalMode,
    ...(input.targetEmail ? { targetEmail: input.targetEmail.trim().toLowerCase() } : {}),
    issuerDeviceId: input.issuerSecret.deviceId,
    signature,
  };
}

export function verifySignedInviteOffer(
  offer: SignedInviteOffer,
  issuerSignPk: string
): boolean {
  const body = encodeCanonicalCbor(
    asCbor({
      approvalMode: offer.approvalMode,
      expiresAt: offer.expiresAt,
      inviteId: offer.inviteId,
      issuerDeviceId: offer.issuerDeviceId,
      maxUses: offer.maxUses,
      networkId: offer.networkId,
      role: offer.role,
      ...(offer.targetEmail ? { targetEmail: offer.targetEmail } : {}),
    })
  );
  return verifyDomainMessage(INVITE_OFFER_DOMAIN, body, offer.signature, issuerSignPk);
}

export function signControlRecord(input: {
  seq: number;
  prevHash: string;
  controlTerm: number;
  op: MeshControlOpPayload;
  signerSecret: DeviceSecretKeyBundle;
}): SignedControlRecord {
  const body = encodeControlRecordBody({
    seq: input.seq,
    prevHash: input.prevHash,
    controlTerm: input.controlTerm,
    opTag: input.op.opTag,
    payload: input.op.payload,
    signerDeviceId: input.signerSecret.deviceId,
  });
  const signature = signDomainMessage(
    CONTROL_RECORD_DOMAIN,
    body,
    input.signerSecret.signSkPkcs8
  );
  const recordHash = computeControlRecordHash(body);
  return {
    seq: input.seq,
    prevHash: input.prevHash,
    controlTerm: input.controlTerm,
    opTag: input.op.opTag,
    payload: input.op.payload,
    signerDeviceId: input.signerSecret.deviceId,
    signature,
    recordHash,
  };
}

/**
 * Signs a control record using the Center node's Ed25519 key (allowed ONLY for
 * `opTag = 2` with a valid admin `SignedInviteOffer` and `opTag = 9` checkpoints).
 */
export function signControlRecordAsCenter(input: {
  seq: number;
  prevHash: string;
  controlTerm: number;
  op:
    | { opTag: 2; payload: AdmitAccountPayload }
    | { opTag: 9; payload: CheckpointPayload };
  centerDeviceId: string;
  centerPrivateKeyPkcs8: string;
}): SignedControlRecord {
  const body = encodeControlRecordBody({
    seq: input.seq,
    prevHash: input.prevHash,
    controlTerm: input.controlTerm,
    opTag: input.op.opTag,
    payload: input.op.payload,
    signerDeviceId: input.centerDeviceId,
  });
  const signature = signDomainMessage(
    CONTROL_RECORD_DOMAIN,
    body,
    input.centerPrivateKeyPkcs8
  );
  const recordHash = computeControlRecordHash(body);
  return {
    seq: input.seq,
    prevHash: input.prevHash,
    controlTerm: input.controlTerm,
    opTag: input.op.opTag,
    payload: input.op.payload,
    signerDeviceId: input.centerDeviceId,
    signature,
    recordHash,
  };
}

export function computeMeshStateDigest(state: VerifiedMeshState): string {
  const snapshot = encodeCanonicalCbor(
    asCbor({
      accounts: [...state.accounts.values()]
        .map((a) => ({
          accountId: a.accountId,
          active: a.active,
          membershipId: a.membershipId,
          role: a.role,
        }))
        .sort((a, b) => a.accountId.localeCompare(b.accountId)),
      centerDeviceId: state.centerDeviceId,
      centerPublicKey: state.centerPublicKey,
      controlTerm: state.controlTerm,
      devices: [...state.devices.values()]
        .map((d) => ({
          accountId: d.accountId,
          active: d.active,
          deviceClass: d.deviceClass,
          deviceId: d.deviceId,
          generation: d.generation,
          membershipId: d.membershipId,
        }))
        .sort((a, b) => a.deviceId.localeCompare(b.deviceId)),
      grants: [...state.grants.values()]
        .map((g) => ({
          grantId: g.grantId,
          grantVersion: g.grantVersion,
          granteeMembershipId: g.granteeMembershipId,
          revoked: g.revoked,
          sourceGeneration: g.sourceGeneration,
        }))
        .sort((a, b) => a.grantId.localeCompare(b.grantId)),
      networkId: state.networkId,
      networkMode: state.networkMode,
      removedMembershipIds: [...state.removedMembershipIds].sort(),
      revokedDeviceIds: [...state.revokedDeviceIds].sort(),
      revokedGrantIds: [...state.revokedGrantIds].sort(),
    })
  );
  return sha256Hex(Buffer.concat([Buffer.from('lodynest-mesh/state-digest/v1\0'), snapshot]));
}

export function createHighWaterMark(state: VerifiedMeshState): ControlHighWaterMark {
  return {
    networkId: state.networkId,
    highestTerm: state.controlTerm,
    highestSeq: state.latestSeq,
    headHash: state.headHash,
    knownRevokedDeviceIds: [...state.revokedDeviceIds].sort(),
    knownRemovedMembershipIds: [...state.removedMembershipIds].sort(),
    knownRevokedGrantIds: [...state.revokedGrantIds].sort(),
  };
}

function executionKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}\0${sessionId}`;
}

function getActivePersonalSigner(
  state: VerifiedMeshState,
  signerDeviceId: string
): { device: VerifiedDeviceState; account: VerifiedAccountState } {
  const device = state.devices.get(signerDeviceId);
  if (!device || !device.active) {
    throw new MeshLedgerError('signer_device_inactive', `Signer device ${signerDeviceId} is not active`);
  }
  if (device.deviceClass !== 'personal') {
    throw new MeshLedgerError(
      'signer_not_personal',
      `Operation requires a personal device, got ${device.deviceClass}`
    );
  }
  const account = state.accounts.get(device.accountId);
  if (!account || !account.active || account.membershipId !== device.membershipId) {
    throw new MeshLedgerError('signer_account_inactive', `Signer account ${device.accountId} is inactive`);
  }
  return { device, account };
}

function applyGenesis(record: SignedControlRecord): VerifiedMeshState {
  if (record.seq !== 0 || record.prevHash !== '0'.repeat(64) || record.controlTerm !== 1) {
    throw new MeshLedgerError('invalid_genesis_header', 'Genesis must have seq=0, zero prevHash, term=1');
  }
  const p = record.payload as GenesisPayload;
  if (!p || (p.networkMode !== 'personal' && p.networkMode !== 'team')) {
    throw new MeshLedgerError('invalid_genesis_payload', 'Malformed genesis payload');
  }
  const ownerDeviceId = computeDeviceId(p.ownerDeviceBundle);
  if (ownerDeviceId !== record.signerDeviceId) {
    throw new MeshLedgerError('genesis_signer_mismatch', 'Genesis signerDeviceId does not match ownerDeviceBundle');
  }
  const body = encodeControlRecordBody(record);
  const expectedHash = computeControlRecordHash(body);
  if (expectedHash !== record.recordHash) {
    throw new MeshLedgerError('record_hash_mismatch', 'Genesis record hash mismatch');
  }
  if (
    !verifyDomainMessage(
      CONTROL_RECORD_DOMAIN,
      body,
      record.signature,
      p.ownerDeviceBundle.signPk
    )
  ) {
    throw new MeshLedgerError('invalid_signature', 'Genesis signature verification failed');
  }
  const networkId = record.recordHash;
  if (
    !verifyDevicePossessionProof({
      networkId: 'genesis',
      accountId: p.ownerAccountId,
      publicBundle: p.ownerDeviceBundle,
      proof: p.ownerDeviceProof,
    }) &&
    !verifyDevicePossessionProof({
      networkId,
      accountId: p.ownerAccountId,
      publicBundle: p.ownerDeviceBundle,
      proof: p.ownerDeviceProof,
    })
  ) {
    throw new MeshLedgerError('invalid_possession', 'Owner genesis device possession proof invalid');
  }

  const accounts = new Map<string, VerifiedAccountState>();
  accounts.set(p.ownerAccountId, {
    accountId: p.ownerAccountId,
    membershipId: p.ownerMembershipId,
    displayName: p.ownerDisplayName,
    role: 'owner',
    active: true,
    admittedAt: p.createdAt,
  });

  const membershipHistory = new Map<string, { accountId: string; active: boolean }>();
  membershipHistory.set(p.ownerMembershipId, { accountId: p.ownerAccountId, active: true });

  const devices = new Map<string, VerifiedDeviceState>();
  devices.set(ownerDeviceId, {
    deviceId: ownerDeviceId,
    accountId: p.ownerAccountId,
    membershipId: p.ownerMembershipId,
    deviceName: p.ownerDeviceName,
    deviceClass: 'personal',
    generation: ownerDeviceId,
    bundle: p.ownerDeviceBundle,
    active: true,
    boundAt: p.createdAt,
  });

  return {
    networkId,
    networkName: p.networkName,
    networkMode: p.networkMode,
    controlTerm: 1,
    latestSeq: 0,
    latestTimestamp: Number.isFinite(p.createdAt) ? p.createdAt : 0,
    headHash: record.recordHash,
    centerDeviceId: p.centerDeviceId,
    centerPublicKey: p.centerPublicKey,
    centerEndpoints: [...p.centerEndpoints],
    accounts,
    membershipHistory,
    devices,
    grants: new Map(),
    executionOwners: new Map(),
    inviteOfferUses: new Map(),
    revokedDeviceIds: new Set(),
    removedMembershipIds: new Set(),
    revokedGrantIds: new Set(),
  };
}

function applyNextRecord(state: VerifiedMeshState, record: SignedControlRecord): void {
  const expectedSeq = state.latestSeq + 1;
  if (record.seq !== expectedSeq) {
    throw new MeshLedgerError(
      'seq_discontinuity',
      `Expected seq ${expectedSeq}, got ${record.seq}`
    );
  }
  if (record.prevHash !== state.headHash) {
    throw new MeshLedgerError('prev_hash_mismatch', `Record ${record.seq} prevHash does not match head`);
  }
  if (record.opTag !== MeshOpTag.RotateCenterTerm && record.controlTerm !== state.controlTerm) {
    throw new MeshLedgerError(
      'stale_control_term',
      `Record ${record.seq} carries term ${record.controlTerm}, expected active term ${state.controlTerm}`
    );
  }

  const body = encodeControlRecordBody(record);
  const expectedHash = computeControlRecordHash(body);
  if (expectedHash !== record.recordHash) {
    throw new MeshLedgerError('record_hash_mismatch', `Record ${record.seq} hash mismatch`);
  }

  // Verify signature based on signer role (personal device OR Center for signed-offer/checkpoint).
  const isCenterSigned = record.signerDeviceId === state.centerDeviceId;
  if (isCenterSigned) {
    if (record.opTag !== MeshOpTag.AdmitAccount && record.opTag !== MeshOpTag.Checkpoint) {
      throw new MeshLedgerError(
        'center_cannot_sign_op',
        `Center device cannot sign opTag ${record.opTag}`
      );
    }
    if (
      !verifyDomainMessage(CONTROL_RECORD_DOMAIN, body, record.signature, state.centerPublicKey)
    ) {
      throw new MeshLedgerError('invalid_signature', `Center signature invalid at seq ${record.seq}`);
    }
  } else {
    const signerDev = state.devices.get(record.signerDeviceId);
    if (!signerDev) {
      throw new MeshLedgerError('unknown_signer', `Unknown signer device ${record.signerDeviceId}`);
    }
    if (
      !verifyDomainMessage(CONTROL_RECORD_DOMAIN, body, record.signature, signerDev.bundle.signPk)
    ) {
      throw new MeshLedgerError('invalid_signature', `Signature verification failed at seq ${record.seq}`);
    }
  }

  switch (record.opTag) {
    case MeshOpTag.UpgradeToTeamMode: {
      const { account } = getActivePersonalSigner(state, record.signerDeviceId);
      if (account.role !== 'owner') {
        throw new MeshLedgerError('requires_owner', 'Only owner can upgrade network to team mode');
      }
      if (state.networkMode === 'team') {
        throw new MeshLedgerError('already_team_mode', 'Network is already in team mode');
      }
      const p = record.payload as UpgradeToTeamPayload;
      if (!p.centerDeviceId || !p.centerPublicKey || p.centerEndpoints.length === 0) {
        throw new MeshLedgerError('team_requires_center', 'Team mode requires a designated Center device and endpoint');
      }
      state.networkMode = 'team';
      state.centerDeviceId = p.centerDeviceId;
      state.centerPublicKey = p.centerPublicKey;
      state.centerEndpoints = [...p.centerEndpoints];
      break;
    }

    case MeshOpTag.AdmitAccount: {
      if (state.networkMode !== 'team') {
        throw new MeshLedgerError('personal_mode_single_account', 'Personal mode does not admit additional accounts');
      }
      const p = record.payload as AdmitAccountPayload;
      if (state.membershipHistory.has(p.membershipId)) {
        throw new MeshLedgerError('membership_id_reused', `membershipId ${p.membershipId} was already used`);
      }
      const existingAccount = state.accounts.get(p.accountId);
      if (existingAccount?.active) {
        throw new MeshLedgerError('account_already_active', `Account ${p.accountId} is already active`);
      }
      if (isCenterSigned) {
        // Must carry a valid admin/owner pre-signed SignedInviteOffer within limits.
        const offer = p.inviteOffer;
        if (!offer || offer.networkId !== state.networkId) {
          throw new MeshLedgerError('missing_invite_offer', 'Center-submitted admission requires valid SignedInviteOffer');
        }
        if (offer.approvalMode !== 'signed-offer') {
          throw new MeshLedgerError('explicit_approval_required', 'Explicit-approval invites cannot be redeemed by Center alone');
        }
        if (!Number.isFinite(p.admittedAt) || p.admittedAt < state.latestTimestamp) {
          throw new MeshLedgerError(
            'timestamp_rollback',
            'Center-submitted admission timestamp cannot regress below latest committed ledger timestamp'
          );
        }
        if (p.admittedAt > offer.expiresAt) {
          throw new MeshLedgerError('invite_offer_expired', 'SignedInviteOffer has expired');
        }
        if (offer.role !== p.role) {
          throw new MeshLedgerError('invite_role_mismatch', 'Admitted role does not match SignedInviteOffer');
        }
        if (offer.targetEmail && p.email?.trim().toLowerCase() !== offer.targetEmail) {
          throw new MeshLedgerError('invite_email_mismatch', 'Email does not match targeted SignedInviteOffer');
        }
        const { account: issuerAcc, device: issuerDev } = getActivePersonalSigner(
          state,
          offer.issuerDeviceId
        );
        if (issuerAcc.role !== 'owner' && issuerAcc.role !== 'admin') {
          throw new MeshLedgerError('invite_issuer_unauthorized', 'Invite issuer is not owner/admin');
        }
        if (p.role === 'admin' && issuerAcc.role !== 'owner') {
          throw new MeshLedgerError('requires_owner', 'Only owner can issue admin invites');
        }
        if (!verifySignedInviteOffer(offer, issuerDev.bundle.signPk)) {
          throw new MeshLedgerError('invalid_invite_offer_sig', 'SignedInviteOffer signature invalid');
        }
        const used = state.inviteOfferUses.get(offer.inviteId) ?? 0;
        if (used >= offer.maxUses) {
          throw new MeshLedgerError('invite_offer_exhausted', 'SignedInviteOffer maxUses reached');
        }
        state.inviteOfferUses.set(offer.inviteId, used + 1);
      } else {
        const { account: signerAcc } = getActivePersonalSigner(state, record.signerDeviceId);
        if (signerAcc.role !== 'owner' && signerAcc.role !== 'admin') {
          throw new MeshLedgerError('requires_admin', 'Only owner/admin can admit accounts');
        }
        if (p.role === 'admin' && signerAcc.role !== 'owner') {
          throw new MeshLedgerError('requires_owner', 'Only owner can admit admin accounts');
        }
      }

      state.accounts.set(p.accountId, {
        accountId: p.accountId,
        membershipId: p.membershipId,
        displayName: p.displayName,
        ...(p.email ? { email: p.email.trim().toLowerCase() } : {}),
        role: p.role,
        active: true,
        admittedAt: p.admittedAt,
      });
      state.membershipHistory.set(p.membershipId, { accountId: p.accountId, active: true });

      if (p.initialDevice) {
        const devId = computeDeviceId(p.initialDevice.bundle);
        if (state.devices.has(devId)) {
          throw new MeshLedgerError('device_id_reused', `Device ${devId} already exists in ledger`);
        }
        if (
          !verifyDevicePossessionProof({
            networkId: state.networkId,
            accountId: p.accountId,
            publicBundle: p.initialDevice.bundle,
            proof: p.initialDevice.proof,
          })
        ) {
          throw new MeshLedgerError('invalid_possession', 'Initial device possession proof failed');
        }
        state.devices.set(devId, {
          deviceId: devId,
          accountId: p.accountId,
          membershipId: p.membershipId,
          deviceName: p.initialDevice.deviceName,
          deviceClass: p.initialDevice.deviceClass,
          generation: devId,
          bundle: p.initialDevice.bundle,
          active: true,
          boundAt: p.admittedAt,
        });
      }
      break;
    }

    case MeshOpTag.RemoveAccount: {
      const { account: signerAcc } = getActivePersonalSigner(state, record.signerDeviceId);
      const p = record.payload as RemoveAccountPayload;
      const target = state.accounts.get(p.accountId);
      if (!target || !target.active || target.membershipId !== p.membershipId) {
        throw new MeshLedgerError('target_account_not_active', 'Target account/membership is not active');
      }
      if (target.role === 'owner') {
        throw new MeshLedgerError('cannot_remove_owner', 'Cannot remove active network owner');
      }
      if (target.role === 'admin' && signerAcc.role !== 'owner') {
        throw new MeshLedgerError('requires_owner', 'Only owner can remove an admin');
      }
      if (signerAcc.role !== 'owner' && signerAcc.role !== 'admin') {
        throw new MeshLedgerError('requires_admin', 'Only owner/admin can remove accounts');
      }

      target.active = false;
      target.removedAt = p.removedAt;
      state.membershipHistory.set(p.membershipId, { accountId: p.accountId, active: false });
      state.removedMembershipIds.add(p.membershipId);

      // Revoke all devices belonging to this membership instance.
      for (const dev of state.devices.values()) {
        if (dev.accountId === p.accountId && dev.membershipId === p.membershipId && dev.active) {
          dev.active = false;
          dev.revokedAt = p.removedAt;
          state.revokedDeviceIds.add(dev.deviceId);
        }
      }
      // Invalidate all grants where this membership is grantee or owner.
      for (const grant of state.grants.values()) {
        if (
          !grant.revoked &&
          (grant.granteeMembershipId === p.membershipId ||
            grant.ownerMembershipId === p.membershipId)
        ) {
          grant.revoked = true;
          state.revokedGrantIds.add(grant.grantId);
        }
      }
      break;
    }

    case MeshOpTag.BindDevice: {
      const { account: signerAcc } = getActivePersonalSigner(state, record.signerDeviceId);
      const p = record.payload as BindDevicePayload;
      const targetAcc = state.accounts.get(p.accountId);
      if (!targetAcc || !targetAcc.active || targetAcc.membershipId !== p.membershipId) {
        throw new MeshLedgerError('target_account_not_active', 'Cannot bind device to inactive account');
      }
      const isSelfBind = signerAcc.accountId === p.accountId;
      const isAdminReset =
        p.isAccountReset === true &&
        (signerAcc.role === 'owner' || (signerAcc.role === 'admin' && targetAcc.role === 'member'));
      if (!isSelfBind && !isAdminReset) {
        throw new MeshLedgerError(
          'unauthorized_device_bind',
          'Device binding must be signed by the account owner personal device (or explicit admin account reset)'
        );
      }

      const newDeviceId = computeDeviceId(p.bundle);
      if (state.devices.has(newDeviceId)) {
        throw new MeshLedgerError('device_id_reused', `Device ${newDeviceId} was already admitted`);
      }
      if (
        !verifyDevicePossessionProof({
          networkId: state.networkId,
          accountId: p.accountId,
          publicBundle: p.bundle,
          proof: p.proof,
        })
      ) {
        throw new MeshLedgerError('invalid_possession', 'Device possession proof failed');
      }

      let generation = newDeviceId;
      if (isAdminReset) {
        if (p.replacesDeviceId) {
          throw new MeshLedgerError(
            'reset_cannot_inherit_generation',
            'Admin account reset must start a fresh generation and cannot preserve old device identity'
          );
        }
        // Revoke all old devices & grants bound to this account's previous devices.
        for (const dev of state.devices.values()) {
          if (dev.accountId === p.accountId && dev.active) {
            dev.active = false;
            dev.revokedAt = p.boundAt;
            state.revokedDeviceIds.add(dev.deviceId);
          }
        }
        for (const grant of state.grants.values()) {
          if (!grant.revoked && grant.ownerAccountId === p.accountId) {
            grant.revoked = true;
            state.revokedGrantIds.add(grant.grantId);
          }
        }
      } else if (p.replacesDeviceId) {
        // Normal key rotation: only an ACTIVE device of the same account/membership can be replaced.
        const oldDev = state.devices.get(p.replacesDeviceId);
        if (
          !oldDev ||
          !oldDev.active ||
          oldDev.accountId !== p.accountId ||
          oldDev.membershipId !== p.membershipId
        ) {
          throw new MeshLedgerError(
            'invalid_replace_target',
            'replacesDeviceId must reference an active device of the same account; revoked/lost devices must re-pair with a fresh generation'
          );
        }
        generation = oldDev.generation;
        oldDev.active = false;
        oldDev.revokedAt = p.boundAt;
        oldDev.replacedByDeviceId = newDeviceId;
        state.revokedDeviceIds.add(oldDev.deviceId);
      }

      state.devices.set(newDeviceId, {
        deviceId: newDeviceId,
        accountId: p.accountId,
        membershipId: p.membershipId,
        deviceName: p.deviceName,
        deviceClass: p.deviceClass,
        generation,
        bundle: p.bundle,
        active: true,
        boundAt: p.boundAt,
      });
      break;
    }

    case MeshOpTag.RevokeDevice: {
      const { account: signerAcc } = getActivePersonalSigner(state, record.signerDeviceId);
      const p = record.payload as RevokeDevicePayload;
      const targetDev = state.devices.get(p.deviceId);
      if (!targetDev || !targetDev.active || targetDev.accountId !== p.accountId) {
        throw new MeshLedgerError('target_device_not_active', 'Target device is not active');
      }
      const targetAcc = state.accounts.get(p.accountId);
      const isSelf = signerAcc.accountId === p.accountId;
      const isAdminOverMember =
        signerAcc.role === 'owner' ||
        (signerAcc.role === 'admin' && targetAcc?.role === 'member');
      if (!isSelf && !isAdminOverMember) {
        throw new MeshLedgerError('unauthorized_revoke_device', 'Not authorized to revoke this device');
      }
      if (targetAcc?.role === 'owner' && targetDev.deviceClass === 'personal') {
        const remainingOwnerPersonal = [...state.devices.values()].filter(
          (d) =>
            d.active &&
            d.accountId === targetAcc.accountId &&
            d.deviceClass === 'personal' &&
            d.deviceId !== targetDev.deviceId
        );
        if (remainingOwnerPersonal.length === 0) {
          throw new MeshLedgerError(
            'last_owner_personal_device',
            'Owner must retain at least one active personal device'
          );
        }
      }
      targetDev.active = false;
      targetDev.revokedAt = p.revokedAt;
      state.revokedDeviceIds.add(targetDev.deviceId);
      break;
    }

    case MeshOpTag.UpsertGrant: {
      const { account: signerAcc } = getActivePersonalSigner(state, record.signerDeviceId);
      const p = record.payload as UpsertGrantPayload;
      const grant = p.grant;
      if (grant.networkId !== state.networkId) {
        throw new MeshLedgerError('grant_network_mismatch', 'Grant networkId mismatch');
      }
      // Strictly owner-signed: Admins and Center CANNOT sign grants on behalf of another user!
      if (
        grant.ownerAccountId !== signerAcc.accountId ||
        grant.ownerMembershipId !== signerAcc.membershipId
      ) {
        throw new MeshLedgerError(
          'grant_signer_not_owner',
          'Only the resource owner personal device may sign or update a MeshGrant'
        );
      }
      const sourceDev = state.devices.get(grant.sourceDeviceId);
      if (
        !sourceDev ||
        sourceDev.accountId !== signerAcc.accountId ||
        sourceDev.generation !== grant.sourceGeneration
      ) {
        throw new MeshLedgerError(
          'grant_source_mismatch',
          'Grant sourceDeviceId / sourceGeneration does not belong to owner'
        );
      }
      const granteeAcc = state.accounts.get(grant.granteeAccountId);
      if (
        !grant.revoked &&
        (!granteeAcc || !granteeAcc.active || granteeAcc.membershipId !== grant.granteeMembershipId)
      ) {
        throw new MeshLedgerError('grant_grantee_inactive', 'Grantee membership is not active');
      }

      const prev = state.grants.get(grant.grantId);
      if (prev) {
        if (prev.ownerAccountId !== signerAcc.accountId) {
          throw new MeshLedgerError('grant_owner_immutable', 'Cannot modify another user grant');
        }
        if (grant.grantVersion <= prev.grantVersion) {
          throw new MeshLedgerError(
            'grant_version_rollback',
            `Grant version ${grant.grantVersion} must exceed ${prev.grantVersion}`
          );
        }
      } else if (grant.grantVersion < 1) {
        throw new MeshLedgerError('invalid_grant_version', 'Initial grantVersion must be >= 1');
      }

      state.grants.set(grant.grantId, structuredClone(grant));
      if (grant.revoked) {
        state.revokedGrantIds.add(grant.grantId);
      }
      break;
    }

    case MeshOpTag.TransferExecutionOwner: {
      const { account: signerAcc } = getActivePersonalSigner(state, record.signerDeviceId);
      const p = record.payload as TransferExecutionOwnerPayload;
      const fromDev = state.devices.get(p.fromDeviceId);
      if (!fromDev || fromDev.accountId !== signerAcc.accountId) {
        throw new MeshLedgerError(
          'invalid_execution_source',
          'Source execution host must belong to the signer account'
        );
      }
      const toDev = state.devices.get(p.toDeviceId);
      if (!toDev || !toDev.active || toDev.accountId !== signerAcc.accountId) {
        throw new MeshLedgerError(
          'invalid_execution_target',
          'Target execution host must be an active device owned by the signer'
        );
      }
      const key = executionKey(p.workspaceId, p.sessionId);
      const prev = state.executionOwners.get(key);
      if (prev) {
        const prevDev = state.devices.get(prev.hostDeviceId);
        if (prev.hostDeviceId !== p.fromDeviceId || !prevDev || prevDev.accountId !== signerAcc.accountId) {
          throw new MeshLedgerError(
            'invalid_execution_source',
            'Only the current execution owner account may transfer session execution ownership'
          );
        }
      }
      const expectedMinEpoch = prev ? prev.executionEpoch + 1 : 1;
      if (p.executionEpoch < expectedMinEpoch) {
        throw new MeshLedgerError(
          'execution_epoch_rollback',
          `executionEpoch ${p.executionEpoch} must be >= ${expectedMinEpoch}`
        );
      }
      state.executionOwners.set(key, {
        workspaceId: p.workspaceId,
        sessionId: p.sessionId,
        hostDeviceId: p.toDeviceId,
        executionEpoch: p.executionEpoch,
        ...(p.continuedSessionId ? { continuedSessionId: p.continuedSessionId } : {}),
        updatedAt: p.transferredAt,
      });
      break;
    }

    case MeshOpTag.RotateCenterTerm: {
      const { account: signerAcc } = getActivePersonalSigner(state, record.signerDeviceId);
      if (signerAcc.role !== 'owner') {
        throw new MeshLedgerError('requires_owner', 'Only owner can rotate center controlTerm');
      }
      const p = record.payload as RotateCenterTermPayload;
      if (p.newControlTerm <= state.controlTerm || record.controlTerm !== p.newControlTerm) {
        throw new MeshLedgerError(
          'control_term_not_monotonic',
          `newControlTerm ${p.newControlTerm} must exceed current term ${state.controlTerm}`
        );
      }
      if (p.minCommitSeq < state.latestSeq) {
        throw new MeshLedgerError(
          'min_commit_seq_rollback',
          `minCommitSeq ${p.minCommitSeq} regresses below ${state.latestSeq}`
        );
      }
      state.controlTerm = p.newControlTerm;
      state.centerDeviceId = p.newCenterDeviceId;
      state.centerPublicKey = p.newCenterPublicKey;
      state.centerEndpoints = [...p.newCenterEndpoints];

      for (const devId of p.reassertedRevokedDeviceIds ?? []) {
        state.revokedDeviceIds.add(devId);
        const dev = state.devices.get(devId);
        if (dev && dev.active) {
          dev.active = false;
          dev.revokedAt = p.rotatedAt;
        }
      }
      for (const memId of p.reassertedRemovedMembershipIds ?? []) {
        state.removedMembershipIds.add(memId);
        const hist = state.membershipHistory.get(memId);
        if (hist) hist.active = false;
        for (const acc of state.accounts.values()) {
          if (acc.membershipId === memId && acc.active) {
            acc.active = false;
            acc.removedAt = p.rotatedAt;
          }
        }
      }
      for (const grantId of p.reassertedRevokedGrantIds ?? []) {
        state.revokedGrantIds.add(grantId);
        const g = state.grants.get(grantId);
        if (g) g.revoked = true;
      }
      break;
    }

    case MeshOpTag.Checkpoint: {
      if (!isCenterSigned) {
        const { account } = getActivePersonalSigner(state, record.signerDeviceId);
        if (account.role !== 'owner' && account.role !== 'admin') {
          throw new MeshLedgerError('requires_admin', 'Only Center or active owner/admin can sign checkpoints');
        }
      }
      const p = record.payload as CheckpointPayload;
      if (p.atSeq !== state.latestSeq) {
        throw new MeshLedgerError('checkpoint_seq_mismatch', 'Checkpoint atSeq mismatch');
      }
      const computed = computeMeshStateDigest(state);
      if (p.stateDigest !== computed) {
        throw new MeshLedgerError('checkpoint_digest_mismatch', 'Checkpoint stateDigest mismatch');
      }
      if (p.ownerSignerDeviceId && p.ownerSignature) {
        const { account, device } = getActivePersonalSigner(state, p.ownerSignerDeviceId);
        if (account.role !== 'owner') {
          throw new MeshLedgerError('requires_owner', 'Checkpoint owner confirmation must be by owner');
        }
        const ok = verifyDomainMessage(
          'lodynest-mesh/checkpoint-confirm/v1\0',
          encodeCanonicalCbor({
            atSeq: p.atSeq,
            controlTerm: record.controlTerm,
            networkId: state.networkId,
            stateDigest: p.stateDigest,
          }),
          p.ownerSignature,
          device.bundle.signPk
        );
        if (!ok) {
          throw new MeshLedgerError('invalid_checkpoint_owner_sig', 'Invalid owner checkpoint signature');
        }
      }
      break;
    }

    default:
      throw new MeshLedgerError('unknown_op_tag', `Unsupported control opTag: ${String(record.opTag)}`);
  }

  const payloadObj = record.payload as Record<string, unknown> | null;
  if (payloadObj && typeof payloadObj === 'object') {
    const candidateTs =
      payloadObj.upgradedAt ??
      payloadObj.admittedAt ??
      payloadObj.removedAt ??
      payloadObj.boundAt ??
      payloadObj.revokedAt ??
      payloadObj.updatedAt ??
      payloadObj.transferredAt ??
      payloadObj.rotatedAt ??
      payloadObj.createdAt;
    if (typeof candidateTs === 'number' && Number.isFinite(candidateTs) && candidateTs > state.latestTimestamp) {
      state.latestTimestamp = candidateTs;
    }
  }
  state.latestSeq = record.seq;
  state.headHash = record.recordHash;
}

/**
 * Replays and cryptographically verifies a full Mesh Control Log from seq 0,
 * enforcing an optional persisted anti-rollback high-water mark so neither a
 * stale backup nor a split-brain old Center can ever roll back revocations or terms.
 */
export function verifyControlLog(
  records: readonly SignedControlRecord[],
  highWater?: ControlHighWaterMark
): VerifiedMeshState {
  if (records.length === 0) {
    throw new MeshLedgerError('empty_log', 'Control log cannot be empty');
  }
  const state = applyGenesis(records[0]!);
  for (let i = 1; i < records.length; i++) {
    applyNextRecord(state, records[i]!);
  }

  if (highWater) {
    if (highWater.networkId !== state.networkId) {
      throw new MeshLedgerError('network_id_mismatch', 'Control log networkId does not match pinned highWater');
    }
    if (state.controlTerm < highWater.highestTerm) {
      throw new MeshLedgerError(
        'control_term_rollback',
        `Control term ${state.controlTerm} rolled back below pinned term ${highWater.highestTerm}`
      );
    }
    if (state.latestSeq < highWater.highestSeq) {
      throw new MeshLedgerError(
        'commit_seq_rollback',
        `Control seq ${state.latestSeq} rolled back below pinned seq ${highWater.highestSeq}`
      );
    }
    const pinnedRec = records[highWater.highestSeq];
    if (!pinnedRec || pinnedRec.recordHash !== highWater.headHash) {
      throw new MeshLedgerError(
        'control_log_fork',
        `Detected forked control log at pinned seq ${highWater.highestSeq}`
      );
    }
    for (const devId of highWater.knownRevokedDeviceIds) {
      if (!state.revokedDeviceIds.has(devId)) {
        throw new MeshLedgerError(
          'revocation_regression',
          `Known revoked device ${devId} is missing from restored control log`
        );
      }
    }
    for (const memId of highWater.knownRemovedMembershipIds) {
      if (!state.removedMembershipIds.has(memId)) {
        throw new MeshLedgerError(
          'revocation_regression',
          `Known removed membership ${memId} is missing from restored control log`
        );
      }
    }
    for (const grantId of highWater.knownRevokedGrantIds) {
      if (!state.revokedGrantIds.has(grantId)) {
        throw new MeshLedgerError(
          'revocation_regression',
          `Known revoked grant ${grantId} is missing from restored control log`
        );
      }
    }
  }

  return state;
}

/**
 * Merges a lagging backup log with newer verified suffix records collected from
 * standbys/peers, returning the highest contiguous verified prefix plus the union
 * of all observed revocations so the Owner can seal a non-regressing `rotateCenterTerm`.
 */
export function reconcileRecoveryLog(input: {
  backupRecords: readonly SignedControlRecord[];
  peerLogs: ReadonlyArray<readonly SignedControlRecord[]>;
}): {
  mergedRecords: SignedControlRecord[];
  mergedState: VerifiedMeshState;
  allRevokedDeviceIds: string[];
  allRemovedMembershipIds: string[];
  allRevokedGrantIds: string[];
} {
  let bestRecords = [...input.backupRecords];
  let bestState = verifyControlLog(bestRecords);

  const revokedDevices = new Set<string>(bestState.revokedDeviceIds);
  const removedMemberships = new Set<string>(bestState.removedMembershipIds);
  const revokedGrants = new Set<string>(bestState.revokedGrantIds);

  for (const candidate of input.peerLogs) {
    if (candidate.length === 0) continue;
    const candidateState = verifyControlLog(candidate);
    if (candidateState.networkId !== bestState.networkId) continue;

    for (const id of candidateState.revokedDeviceIds) revokedDevices.add(id);
    for (const id of candidateState.removedMembershipIds) removedMemberships.add(id);
    for (const id of candidateState.revokedGrantIds) revokedGrants.add(id);

    if (
      candidateState.controlTerm > bestState.controlTerm ||
      (candidateState.controlTerm === bestState.controlTerm &&
        candidateState.latestSeq > bestState.latestSeq)
    ) {
      bestRecords = [...candidate];
      bestState = candidateState;
    }
  }

  return {
    mergedRecords: bestRecords,
    mergedState: bestState,
    allRevokedDeviceIds: [...revokedDevices].sort(),
    allRemovedMembershipIds: [...removedMemberships].sort(),
    allRevokedGrantIds: [...revokedGrants].sort(),
  };
}
