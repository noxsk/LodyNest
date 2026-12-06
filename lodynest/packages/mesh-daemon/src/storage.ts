import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  sha256Hex,
  type ControlHighWaterMark,
  type EncryptedAttachmentPayload,
  type EncryptedReplicaRecord,
  type SessionReplicaKey,
  type SignedControlRecord,
  type SignedInviteOffer,
  type WrappedSessionKeyEnvelope,
} from '../../mesh-core/src/index.ts';

export type ExecutionJournalStatus =
  | 'waiting_delivery'
  | 'delivered'
  | 'started'
  | 'completed'
  | 'rejected';

export interface ExecutionJournalEntry {
  requestId: string;
  networkId: string;
  targetDeviceId: string;
  requesterDeviceId: string;
  workspaceId: string;
  sessionId: string;
  executionEpoch: number;
  method: string;
  payloadSha256: string;
  deterministicTurnId: string;
  status: ExecutionJournalStatus;
  resultJson: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TeamAccountRow {
  accountId: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: 'owner' | 'admin' | 'member';
  membershipId: string;
  status: 'active' | 'suspended' | 'removed';
  createdAt: number;
  updatedAt: number;
}

export interface TeamInviteRow {
  inviteId: string;
  inviteSecretHash: string;
  offer: SignedInviteOffer;
  maxUses: number;
  usedCount: number;
  expiresAt: number;
  revoked: boolean;
  note?: string;
  createdByAccountId: string;
  createdAt: number;
}

export interface TeamPendingApprovalRow {
  approvalId: string;
  kind: 'account_join' | 'second_device';
  accountId: string;
  verificationCode: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  createdAt: number;
  expiresAt: number;
}

export interface TeamAuditEntry {
  id: number;
  actorAccountId: string;
  actorDeviceId: string;
  action: string;
  targetId: string;
  metaJson: string;
  createdAt: number;
}

export type WebAuthMode = 'password' | 'password-and-passkey' | 'passkey-only';

export interface WebAuthConfigRow {
  enabled: boolean;
  authMode: WebAuthMode;
  passwordHash: string | null;
  passkeyRpId: string | null;
  passkeyRpName: string | null;
  sessionMaxAgeSeconds: number;
  sessionIdleTimeoutSeconds: number;
  customTlsCertPath: string | null;
  customTlsKeyPath: string | null;
  updatedAt: number;
}

export interface WebPasskeyRow {
  credentialId: string;
  rpId: string;
  publicKeyCose: string;
  coseAlg: number;
  signCount: number;
  label: string;
  transports: string[];
  backedUp: boolean;
  verifiedAssertion: boolean;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface WebSessionRow {
  sessionId: string;
  tokenHash: string;
  authMethod: 'password' | 'passkey';
  credentialId: string | null;
  userAgent: string;
  remoteIp: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  revokedAt: number | null;
}

export interface WebEnrollTokenRow {
  tokenHash: string;
  purpose: 'initial_passkey' | 'add_passkey';
  rpId: string | null;
  label: string | null;
  activatePasskeyOnly: boolean;
  expiresAt: number;
  consumedAt: number | null;
  createdAt: number;
}

export function deriveDeterministicTurnId(networkId: string, requestId: string): string {
  return `mturn_${sha256Hex(`lodynest-mesh/turn-id/v1\0${networkId}\0${requestId}`).slice(0, 24)}`;
}

/**
 * Durable SQLite WAL store for LodyNest Mesh:
 * - Signed Mesh Control Log & anti-rollback high-water marks
 * - Unilateral local peer blocklist
 * - Mesh Execution Journal & Outbox (4-state idempotency)
 * - Team Center Auth Store (zero Convex dependency)
 * - Resource-level `K_session` Encrypted Replica Store
 */
export class MeshSqliteStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.dbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.hardenDbPermissions();
    this.pruneExpiredRecords();
  }

  private hardenDbPermissions(): void {
    if (process.platform === 'win32') return;
    for (const p of [this.dbPath, `${this.dbPath}-wal`, `${this.dbPath}-shm`]) {
      try {
        if (fs.existsSync(p)) {
          fs.chmodSync(p, 0o600);
        }
      } catch {
        // Ignore if transient file vanished
      }
    }
  }

  pruneExpiredRecords(nowMs = Date.now()): void {
    try {
      this.db.prepare('DELETE FROM team_sessions WHERE expires_at <= ?').run(nowMs);
      this.db
        .prepare('DELETE FROM team_pending_approvals WHERE expires_at <= ?')
        .run(nowMs);
      this.db.prepare('DELETE FROM web_sessions WHERE expires_at <= ?').run(nowMs);
      this.db.prepare('DELETE FROM web_enroll_tokens WHERE expires_at <= ?').run(nowMs);
      const journalCutoff = nowMs - 7 * 24 * 60 * 60 * 1000;
      this.db
        .prepare("DELETE FROM execution_journal WHERE status IN ('completed', 'rejected') AND updated_at < ?")
        .run(journalCutoff);
    } catch {
      // Best-effort housekeeping
    }
  }

  close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS control_log (
        seq INTEGER PRIMARY KEY,
        record_hash TEXT NOT NULL UNIQUE,
        control_term INTEGER NOT NULL,
        op_tag INTEGER NOT NULL,
        record_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS high_water (
        network_id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS local_blocked_peers (
        device_id TEXT PRIMARY KEY,
        reason TEXT,
        blocked_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS execution_journal (
        request_id TEXT PRIMARY KEY,
        network_id TEXT NOT NULL,
        target_device_id TEXT NOT NULL,
        requester_device_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        execution_epoch INTEGER NOT NULL,
        method TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        deterministic_turn_id TEXT NOT NULL,
        status TEXT NOT NULL,
        result_json TEXT,
        error_code TEXT,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_accounts (
        account_id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        membership_id TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        device_id TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_invites (
        invite_id TEXT PRIMARY KEY,
        invite_secret_hash TEXT NOT NULL,
        offer_json TEXT NOT NULL,
        max_uses INTEGER NOT NULL,
        used_count INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        created_by_account_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_pending_approvals (
        approval_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        account_id TEXT NOT NULL,
        verification_code TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_account_id TEXT NOT NULL,
        actor_device_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target_id TEXT NOT NULL,
        meta_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS replica_resources (
        resource_id TEXT PRIMARY KEY,
        owner_account_id TEXT NOT NULL,
        owner_device_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS replica_envelopes (
        resource_id TEXT NOT NULL,
        key_epoch INTEGER NOT NULL,
        recipient_device_id TEXT NOT NULL,
        envelope_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (resource_id, key_epoch, recipient_device_id)
      );

      CREATE INDEX IF NOT EXISTS idx_replica_envelopes_recipient_resource
        ON replica_envelopes (recipient_device_id, resource_id);

      CREATE TABLE IF NOT EXISTS replica_records (
        resource_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        seq INTEGER NOT NULL,
        key_epoch INTEGER NOT NULL,
        record_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (resource_id, kind, seq)
      );

      CREATE TABLE IF NOT EXISTS replica_attachments (
        resource_id TEXT NOT NULL,
        attachment_id TEXT NOT NULL,
        key_epoch INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (resource_id, attachment_id)
      );

      CREATE TABLE IF NOT EXISTS local_session_keys (
        resource_id TEXT NOT NULL,
        key_epoch INTEGER NOT NULL,
        key_json TEXT NOT NULL,
        PRIMARY KEY (resource_id, key_epoch)
      );

      CREATE TABLE IF NOT EXISTS peer_endpoints (
        device_id TEXT PRIMARY KEY,
        endpoints_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS web_auth_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        auth_mode TEXT NOT NULL DEFAULT 'password',
        password_hash TEXT,
        passkey_rp_id TEXT,
        passkey_rp_name TEXT,
        session_max_age_sec INTEGER NOT NULL DEFAULT 604800,
        session_idle_sec INTEGER NOT NULL DEFAULT 86400,
        custom_tls_cert_path TEXT,
        custom_tls_key_path TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS web_passkeys (
        credential_id TEXT PRIMARY KEY,
        rp_id TEXT NOT NULL,
        public_key_cose TEXT NOT NULL,
        cose_alg INTEGER NOT NULL,
        sign_count INTEGER NOT NULL DEFAULT 0,
        label TEXT NOT NULL,
        transports_json TEXT NOT NULL DEFAULT '[]',
        backed_up INTEGER NOT NULL DEFAULT 0,
        verified_assertion INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS web_sessions (
        session_id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        auth_method TEXT NOT NULL,
        credential_id TEXT,
        user_agent TEXT NOT NULL DEFAULT '',
        remote_ip TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_web_sessions_active
        ON web_sessions (revoked_at, expires_at);

      CREATE TABLE IF NOT EXISTS web_enroll_tokens (
        token_hash TEXT PRIMARY KEY,
        purpose TEXT NOT NULL,
        rp_id TEXT,
        label TEXT,
        activate_passkey_only INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER,
        created_at INTEGER NOT NULL
      );
    `);
  }

  // --- Control Log & High-Water ---

  getControlLog(sinceSeq = -1): SignedControlRecord[] {
    const rows = this.db
      .prepare('SELECT record_json FROM control_log WHERE seq > ? ORDER BY seq ASC')
      .all(sinceSeq) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as SignedControlRecord);
  }

  appendControlRecord(record: SignedControlRecord): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO control_log (seq, record_hash, control_term, op_tag, record_json) VALUES (?, ?, ?, ?, ?)'
      )
      .run(record.seq, record.recordHash, record.controlTerm, record.opTag, JSON.stringify(record));
  }

  replaceControlLog(records: readonly SignedControlRecord[]): void {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.exec('DELETE FROM control_log;');
      const stmt = this.db.prepare(
        'INSERT INTO control_log (seq, record_hash, control_term, op_tag, record_json) VALUES (?, ?, ?, ?, ?)'
      );
      for (const r of records) {
        stmt.run(r.seq, r.recordHash, r.controlTerm, r.opTag, JSON.stringify(r));
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  getHighWaterMark(networkId: string): ControlHighWaterMark | null {
    const row = this.db
      .prepare('SELECT data_json FROM high_water WHERE network_id = ?')
      .get(networkId) as { data_json: string } | undefined;
    return row ? (JSON.parse(row.data_json) as ControlHighWaterMark) : null;
  }

  saveHighWaterMark(hw: ControlHighWaterMark): void {
    this.db
      .prepare('INSERT OR REPLACE INTO high_water (network_id, data_json) VALUES (?, ?)')
      .run(hw.networkId, JSON.stringify(hw));
  }

  // --- Local Unilateral Peer Blocklist ---

  blockPeerLocally(deviceId: string, reason?: string): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO local_blocked_peers (device_id, reason, blocked_at) VALUES (?, ?, ?)'
      )
      .run(deviceId, reason ?? null, Date.now());
  }

  unblockPeerLocally(deviceId: string): void {
    this.db.prepare('DELETE FROM local_blocked_peers WHERE device_id = ?').run(deviceId);
  }

  getLocallyBlockedPeers(): Set<string> {
    const rows = this.db.prepare('SELECT device_id FROM local_blocked_peers').all() as Array<{
      device_id: string;
    }>;
    return new Set(rows.map((r) => r.device_id));
  }

  // --- Execution Journal (Strictly Idempotent 4-State Claim) ---

  getExecutionEntry(requestId: string): ExecutionJournalEntry | null {
    const row = this.db
      .prepare('SELECT * FROM execution_journal WHERE request_id = ?')
      .get(requestId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      requestId: String(row.request_id),
      networkId: String(row.network_id),
      targetDeviceId: String(row.target_device_id),
      requesterDeviceId: String(row.requester_device_id),
      workspaceId: String(row.workspace_id),
      sessionId: String(row.session_id),
      executionEpoch: Number(row.execution_epoch),
      method: String(row.method),
      payloadSha256: String(row.payload_sha256),
      deterministicTurnId: String(row.deterministic_turn_id),
      status: row.status as ExecutionJournalStatus,
      resultJson: row.result_json === null ? null : String(row.result_json),
      errorCode: row.error_code === null ? null : String(row.error_code),
      errorMessage: row.error_message === null ? null : String(row.error_message),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  /**
   * Atomically records delivery and claims a request for execution.
   * - Same `requestId` + different `payloadSha256` or `requesterDeviceId` => `conflict`.
   * - Already `started` / `completed` / `rejected` => returns existing entry without re-running!
   * - Newly inserted or transitioning from `delivered` => claims `started` atomically.
   */
  claimExecution(input: {
    requestId: string;
    networkId: string;
    targetDeviceId: string;
    requesterDeviceId: string;
    workspaceId: string;
    sessionId: string;
    executionEpoch: number;
    method: string;
    payloadSha256: string;
  }):
    | { outcome: 'claimed'; entry: ExecutionJournalEntry }
    | { outcome: 'duplicate'; entry: ExecutionJournalEntry }
    | { outcome: 'conflict'; entry: ExecutionJournalEntry } {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const existing = this.getExecutionEntry(input.requestId);
      if (existing) {
        if (
          existing.payloadSha256 !== input.payloadSha256 ||
          existing.requesterDeviceId !== input.requesterDeviceId ||
          existing.method !== input.method
        ) {
          this.db.exec('COMMIT;');
          return { outcome: 'conflict', entry: existing };
        }
        if (
          existing.status === 'started' ||
          existing.status === 'completed' ||
          existing.status === 'rejected'
        ) {
          this.db.exec('COMMIT;');
          return { outcome: 'duplicate', entry: existing };
        }
        this.db
          .prepare('UPDATE execution_journal SET status = ?, updated_at = ? WHERE request_id = ?')
          .run('started', now, input.requestId);
        const claimed = this.getExecutionEntry(input.requestId)!;
        this.db.exec('COMMIT;');
        return { outcome: 'claimed', entry: claimed };
      }

      const turnId = deriveDeterministicTurnId(input.networkId, input.requestId);
      this.db
        .prepare(
          `INSERT INTO execution_journal (
            request_id, network_id, target_device_id, requester_device_id,
            workspace_id, session_id, execution_epoch, method, payload_sha256,
            deterministic_turn_id, status, result_json, error_code, error_message,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
        )
        .run(
          input.requestId,
          input.networkId,
          input.targetDeviceId,
          input.requesterDeviceId,
          input.workspaceId,
          input.sessionId,
          input.executionEpoch,
          input.method,
          input.payloadSha256,
          turnId,
          'started',
          now,
          now
        );
      const entry = this.getExecutionEntry(input.requestId)!;
      this.db.exec('COMMIT;');
      return { outcome: 'claimed', entry };
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  completeExecution(requestId: string, result: unknown): void {
    this.db
      .prepare(
        'UPDATE execution_journal SET status = ?, result_json = ?, updated_at = ? WHERE request_id = ?'
      )
      .run('completed', JSON.stringify(result), Date.now(), requestId);
  }

  rejectExecution(requestId: string, errorCode: string, errorMessage: string): void {
    this.db
      .prepare(
        'UPDATE execution_journal SET status = ?, error_code = ?, error_message = ?, updated_at = ? WHERE request_id = ?'
      )
      .run('rejected', errorCode, errorMessage, Date.now(), requestId);
  }

  // --- Team Center Auth Store ---

  upsertTeamAccount(row: TeamAccountRow): void {
    this.db
      .prepare(
        `INSERT INTO team_accounts (
          account_id, email, display_name, password_hash, role, membership_id, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          email = excluded.email,
          display_name = excluded.display_name,
          password_hash = excluded.password_hash,
          role = excluded.role,
          membership_id = excluded.membership_id,
          status = excluded.status,
          updated_at = excluded.updated_at`
      )
      .run(
        row.accountId,
        row.email.trim().toLowerCase(),
        row.displayName,
        row.passwordHash,
        row.role,
        row.membershipId,
        row.status,
        row.createdAt,
        row.updatedAt
      );
  }

  getTeamAccountByEmail(email: string): TeamAccountRow | null {
    const r = this.db
      .prepare('SELECT * FROM team_accounts WHERE email = ?')
      .get(email.trim().toLowerCase()) as Record<string, unknown> | undefined;
    return r ? this.mapTeamAccount(r) : null;
  }

  getTeamAccountById(accountId: string): TeamAccountRow | null {
    const r = this.db
      .prepare('SELECT * FROM team_accounts WHERE account_id = ?')
      .get(accountId) as Record<string, unknown> | undefined;
    return r ? this.mapTeamAccount(r) : null;
  }

  listTeamAccounts(): TeamAccountRow[] {
    const rows = this.db
      .prepare('SELECT * FROM team_accounts ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTeamAccount(r));
  }

  private mapTeamAccount(r: Record<string, unknown>): TeamAccountRow {
    return {
      accountId: String(r.account_id),
      email: String(r.email),
      displayName: String(r.display_name),
      passwordHash: String(r.password_hash),
      role: r.role as 'owner' | 'admin' | 'member',
      membershipId: String(r.membership_id),
      status: r.status as 'active' | 'suspended' | 'removed',
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  createTeamSession(accountId: string, deviceId?: string, ttlMs = 7 * 24 * 60 * 60 * 1000): string {
    const rawToken = `lns_${crypto.randomBytes(24).toString('base64url')}`;
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO team_sessions (token_hash, account_id, device_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(tokenHash, accountId, deviceId ?? null, now + ttlMs, now);
    return rawToken;
  }

  verifyTeamSession(rawToken: string): { accountId: string; deviceId: string | null } | null {
    const tokenHash = sha256Hex(rawToken);
    const row = this.db
      .prepare('SELECT account_id, device_id, expires_at FROM team_sessions WHERE token_hash = ?')
      .get(tokenHash) as { account_id: string; device_id: string | null; expires_at: number } | undefined;
    if (!row || Date.now() >= row.expires_at) return null;
    const acc = this.getTeamAccountById(row.account_id);
    if (!acc || acc.status !== 'active') return null;
    return { accountId: row.account_id, deviceId: row.device_id };
  }

  revokeTeamSessionsForAccount(accountId: string): void {
    this.db.prepare('DELETE FROM team_sessions WHERE account_id = ?').run(accountId);
  }

  saveTeamInvite(row: TeamInviteRow): void {
    this.db
      .prepare(
        `INSERT INTO team_invites (
          invite_id, invite_secret_hash, offer_json, max_uses, used_count, expires_at, revoked, note, created_by_account_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.inviteId,
        row.inviteSecretHash,
        JSON.stringify(row.offer),
        row.maxUses,
        row.usedCount,
        row.expiresAt,
        row.revoked ? 1 : 0,
        row.note ?? null,
        row.createdByAccountId,
        row.createdAt
      );
  }

  getTeamInvite(inviteId: string): TeamInviteRow | null {
    const r = this.db
      .prepare('SELECT * FROM team_invites WHERE invite_id = ?')
      .get(inviteId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      inviteId: String(r.invite_id),
      inviteSecretHash: String(r.invite_secret_hash),
      offer: JSON.parse(String(r.offer_json)) as SignedInviteOffer,
      maxUses: Number(r.max_uses),
      usedCount: Number(r.used_count),
      expiresAt: Number(r.expires_at),
      revoked: Number(r.revoked) === 1,
      ...(r.note ? { note: String(r.note) } : {}),
      createdByAccountId: String(r.created_by_account_id),
      createdAt: Number(r.created_at),
    };
  }

  listTeamInvites(): TeamInviteRow[] {
    const rows = this.db
      .prepare('SELECT invite_id FROM team_invites ORDER BY created_at DESC')
      .all() as Array<{ invite_id: string }>;
    return rows.map((r) => this.getTeamInvite(r.invite_id)!).filter(Boolean);
  }

  incrementTeamInviteUsage(inviteId: string): void {
    this.db
      .prepare('UPDATE team_invites SET used_count = used_count + 1 WHERE invite_id = ?')
      .run(inviteId);
  }

  /**
   * Atomically increments `used_count` only if the invite is active, unrevoked,
   * unexpired, and strictly below `max_uses` (prevents concurrent TOCTOU over-redemption).
   */
  consumeTeamInviteUsage(inviteId: string, nowMs: number): boolean {
    const info = this.db
      .prepare(
        'UPDATE team_invites SET used_count = used_count + 1 WHERE invite_id = ? AND revoked = 0 AND used_count < max_uses AND expires_at >= ?'
      )
      .run(inviteId, nowMs);
    return Number(info.changes ?? 0) > 0;
  }

  revokeTeamInvite(inviteId: string): void {
    this.db.prepare('UPDATE team_invites SET revoked = 1 WHERE invite_id = ?').run(inviteId);
  }

  savePendingApproval(row: TeamPendingApprovalRow): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO team_pending_approvals (
          approval_id, kind, account_id, verification_code, payload_json, status, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.approvalId,
        row.kind,
        row.accountId,
        row.verificationCode,
        JSON.stringify(row.payload),
        row.status,
        row.createdAt,
        row.expiresAt
      );
  }

  getPendingApproval(approvalId: string): TeamPendingApprovalRow | null {
    const r = this.db
      .prepare('SELECT * FROM team_pending_approvals WHERE approval_id = ?')
      .get(approvalId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      approvalId: String(r.approval_id),
      kind: r.kind as 'account_join' | 'second_device',
      accountId: String(r.account_id),
      verificationCode: String(r.verification_code),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      status: r.status as 'pending' | 'approved' | 'rejected' | 'expired',
      createdAt: Number(r.created_at),
      expiresAt: Number(r.expires_at),
    };
  }

  listPendingApprovals(filter?: { accountId?: string; kind?: string }): TeamPendingApprovalRow[] {
    const rows = this.db
      .prepare('SELECT approval_id FROM team_pending_approvals WHERE status = ? ORDER BY created_at DESC')
      .all('pending') as Array<{ approval_id: string }>;
    const now = Date.now();
    return rows
      .map((r) => this.getPendingApproval(r.approval_id)!)
      .filter((row) => {
        if (!row || row.expiresAt < now) return false;
        if (filter?.accountId && row.accountId !== filter.accountId) return false;
        if (filter?.kind && row.kind !== filter.kind) return false;
        return true;
      });
  }

  appendAudit(entry: Omit<TeamAuditEntry, 'id'>): void {
    this.db
      .prepare(
        'INSERT INTO team_audit_log (actor_account_id, actor_device_id, action, target_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        entry.actorAccountId,
        entry.actorDeviceId,
        entry.action,
        entry.targetId,
        entry.metaJson,
        entry.createdAt
      );
  }

  listAuditLog(limit = 100): TeamAuditEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM team_audit_log ORDER BY id DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      actorAccountId: String(r.actor_account_id),
      actorDeviceId: String(r.actor_device_id),
      action: String(r.action),
      targetId: String(r.target_id),
      metaJson: String(r.meta_json),
      createdAt: Number(r.created_at),
    }));
  }

  // --- Encrypted Replica Store (`K_session` Opaque Ciphertext Only) ---

  claimOrVerifyReplicaOwner(resourceId: string, ownerAccountId: string, ownerDeviceId: string): boolean {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const existing = this.db
        .prepare('SELECT owner_account_id, owner_device_id FROM replica_resources WHERE resource_id = ?')
        .get(resourceId) as { owner_account_id: string; owner_device_id: string } | undefined;
      if (existing) {
        this.db.exec('COMMIT;');
        return existing.owner_account_id === ownerAccountId;
      }
      this.db
        .prepare(
          'INSERT INTO replica_resources (resource_id, owner_account_id, owner_device_id, created_at) VALUES (?, ?, ?, ?)'
        )
        .run(resourceId, ownerAccountId, ownerDeviceId, Date.now());
      this.db.exec('COMMIT;');
      return true;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  getReplicaResourceOwner(
    resourceId: string
  ): { ownerAccountId: string; ownerDeviceId: string } | null {
    const row = this.db
      .prepare('SELECT owner_account_id, owner_device_id FROM replica_resources WHERE resource_id = ?')
      .get(resourceId) as { owner_account_id: string; owner_device_id: string } | undefined;
    return row
      ? { ownerAccountId: row.owner_account_id, ownerDeviceId: row.owner_device_id }
      : null;
  }

  putReplicaEnvelope(env: WrappedSessionKeyEnvelope): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO replica_envelopes (resource_id, key_epoch, recipient_device_id, envelope_json, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(env.resourceId, env.keyEpoch, env.recipientDeviceId, JSON.stringify(env), Date.now());
  }

  getReplicaEnvelopesForDevice(
    recipientDeviceId: string,
    resourceId?: string
  ): WrappedSessionKeyEnvelope[] {
    const rows = resourceId
      ? (this.db
          .prepare(
            'SELECT envelope_json FROM replica_envelopes WHERE recipient_device_id = ? AND resource_id = ? ORDER BY key_epoch ASC'
          )
          .all(recipientDeviceId, resourceId) as Array<{ envelope_json: string }>)
      : (this.db
          .prepare(
            'SELECT envelope_json FROM replica_envelopes WHERE recipient_device_id = ? ORDER BY resource_id, key_epoch ASC'
          )
          .all(recipientDeviceId) as Array<{ envelope_json: string }>);
    return rows.map((r) => JSON.parse(r.envelope_json) as WrappedSessionKeyEnvelope);
  }

  putReplicaRecord(record: EncryptedReplicaRecord): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO replica_records (resource_id, kind, seq, key_epoch, record_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(record.resourceId, record.kind, record.seq, record.keyEpoch, JSON.stringify(record), Date.now());
  }

  getReplicaRecords(resourceId: string, kind?: 'meta-card' | 'history-chunk'): EncryptedReplicaRecord[] {
    const rows = kind
      ? (this.db
          .prepare(
            'SELECT record_json FROM replica_records WHERE resource_id = ? AND kind = ? ORDER BY seq ASC'
          )
          .all(resourceId, kind) as Array<{ record_json: string }>)
      : (this.db
          .prepare('SELECT record_json FROM replica_records WHERE resource_id = ? ORDER BY seq ASC')
          .all(resourceId) as Array<{ record_json: string }>);
    return rows.map((r) => JSON.parse(r.record_json) as EncryptedReplicaRecord);
  }

  putReplicaAttachment(att: EncryptedAttachmentPayload): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO replica_attachments (resource_id, attachment_id, key_epoch, payload_json, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(att.resourceId, att.attachmentId, att.keyEpoch, JSON.stringify(att), Date.now());
  }

  getReplicaAttachment(resourceId: string, attachmentId: string): EncryptedAttachmentPayload | null {
    const row = this.db
      .prepare(
        'SELECT payload_json FROM replica_attachments WHERE resource_id = ? AND attachment_id = ?'
      )
      .get(resourceId, attachmentId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as EncryptedAttachmentPayload) : null;
  }

  // --- Local Session Keys & Discovered Peer Endpoints ---

  saveLocalSessionKey(key: SessionReplicaKey): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO local_session_keys (resource_id, key_epoch, key_json) VALUES (?, ?, ?)'
      )
      .run(key.resourceId, key.keyEpoch, JSON.stringify(key));
  }

  getLatestLocalSessionKey(resourceId: string): SessionReplicaKey | null {
    const row = this.db
      .prepare(
        'SELECT key_json FROM local_session_keys WHERE resource_id = ? ORDER BY key_epoch DESC LIMIT 1'
      )
      .get(resourceId) as { key_json: string } | undefined;
    return row ? (JSON.parse(row.key_json) as SessionReplicaKey) : null;
  }

  getAllLocalSessionKeys(resourceId: string): SessionReplicaKey[] {
    const rows = this.db
      .prepare('SELECT key_json FROM local_session_keys WHERE resource_id = ? ORDER BY key_epoch ASC')
      .all(resourceId) as Array<{ key_json: string }>;
    return rows.map((r) => JSON.parse(r.key_json) as SessionReplicaKey);
  }

  upsertPeerEndpoints(deviceId: string, endpoints: readonly { kind: string; origin: string }[]): void {
    this.db
      .prepare('INSERT OR REPLACE INTO peer_endpoints (device_id, endpoints_json, updated_at) VALUES (?, ?, ?)')
      .run(deviceId, JSON.stringify(endpoints), Date.now());
  }

  getPeerEndpoints(deviceId: string): Array<{ kind: 'lan' | 'tailscale' | 'public'; origin: string }> {
    const row = this.db
      .prepare('SELECT endpoints_json FROM peer_endpoints WHERE device_id = ?')
      .get(deviceId) as { endpoints_json: string } | undefined;
    return row
      ? (JSON.parse(row.endpoints_json) as Array<{ kind: 'lan' | 'tailscale' | 'public'; origin: string }>)
      : [];
  }

  // --- LodyNest Web Auth, Passkey & Sessions ---

  getWebAuthConfig(): WebAuthConfigRow {
    const row = this.db
      .prepare(
        'SELECT enabled, auth_mode, password_hash, passkey_rp_id, passkey_rp_name, session_max_age_sec, session_idle_sec, custom_tls_cert_path, custom_tls_key_path, updated_at FROM web_auth_config WHERE id = 1'
      )
      .get() as
      | {
          enabled: number;
          auth_mode: string;
          password_hash: string | null;
          passkey_rp_id: string | null;
          passkey_rp_name: string | null;
          session_max_age_sec: number;
          session_idle_sec: number;
          custom_tls_cert_path: string | null;
          custom_tls_key_path: string | null;
          updated_at: number;
        }
      | undefined;
    if (!row) {
      return {
        enabled: false,
        authMode: 'password',
        passwordHash: null,
        passkeyRpId: null,
        passkeyRpName: null,
        sessionMaxAgeSeconds: 7 * 24 * 60 * 60,
        sessionIdleTimeoutSeconds: 24 * 60 * 60,
        customTlsCertPath: null,
        customTlsKeyPath: null,
        updatedAt: 0,
      };
    }
    const authMode: WebAuthMode =
      row.auth_mode === 'password-and-passkey' || row.auth_mode === 'passkey-only'
        ? row.auth_mode
        : 'password';
    return {
      enabled: row.enabled === 1,
      authMode,
      passwordHash: row.password_hash ?? null,
      passkeyRpId: row.passkey_rp_id ?? null,
      passkeyRpName: row.passkey_rp_name ?? null,
      sessionMaxAgeSeconds: row.session_max_age_sec,
      sessionIdleTimeoutSeconds: row.session_idle_sec,
      customTlsCertPath: row.custom_tls_cert_path ?? null,
      customTlsKeyPath: row.custom_tls_key_path ?? null,
      updatedAt: row.updated_at,
    };
  }

  saveWebAuthConfig(config: WebAuthConfigRow): void {
    this.db
      .prepare(
        `INSERT INTO web_auth_config (
          id, enabled, auth_mode, password_hash, passkey_rp_id, passkey_rp_name,
          session_max_age_sec, session_idle_sec, custom_tls_cert_path, custom_tls_key_path, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          enabled = excluded.enabled,
          auth_mode = excluded.auth_mode,
          password_hash = excluded.password_hash,
          passkey_rp_id = excluded.passkey_rp_id,
          passkey_rp_name = excluded.passkey_rp_name,
          session_max_age_sec = excluded.session_max_age_sec,
          session_idle_sec = excluded.session_idle_sec,
          custom_tls_cert_path = excluded.custom_tls_cert_path,
          custom_tls_key_path = excluded.custom_tls_key_path,
          updated_at = excluded.updated_at`
      )
      .run(
        config.enabled ? 1 : 0,
        config.authMode,
        config.passwordHash,
        config.passkeyRpId,
        config.passkeyRpName,
        config.sessionMaxAgeSeconds,
        config.sessionIdleTimeoutSeconds,
        config.customTlsCertPath,
        config.customTlsKeyPath,
        config.updatedAt
      );
  }

  private mapWebPasskeyRow(r: Record<string, unknown>): WebPasskeyRow {
    let transports: string[] = [];
    try {
      const parsed = JSON.parse(String(r.transports_json ?? '[]'));
      if (Array.isArray(parsed)) transports = parsed.filter((t): t is string => typeof t === 'string');
    } catch {
      transports = [];
    }
    return {
      credentialId: String(r.credential_id),
      rpId: String(r.rp_id),
      publicKeyCose: String(r.public_key_cose),
      coseAlg: Number(r.cose_alg),
      signCount: Number(r.sign_count),
      label: String(r.label),
      transports,
      backedUp: Number(r.backed_up) === 1,
      verifiedAssertion: Number(r.verified_assertion) === 1,
      createdAt: Number(r.created_at),
      lastUsedAt: r.last_used_at === null || r.last_used_at === undefined ? null : Number(r.last_used_at),
      revokedAt: r.revoked_at === null || r.revoked_at === undefined ? null : Number(r.revoked_at),
    };
  }

  listWebPasskeys(options?: { includeRevoked?: boolean }): WebPasskeyRow[] {
    const sql = options?.includeRevoked
      ? 'SELECT * FROM web_passkeys ORDER BY created_at ASC'
      : 'SELECT * FROM web_passkeys WHERE revoked_at IS NULL ORDER BY created_at ASC';
    const rows = this.db.prepare(sql).all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapWebPasskeyRow(r));
  }

  getWebPasskey(credentialId: string): WebPasskeyRow | null {
    const row = this.db
      .prepare('SELECT * FROM web_passkeys WHERE credential_id = ?')
      .get(credentialId) as Record<string, unknown> | undefined;
    return row ? this.mapWebPasskeyRow(row) : null;
  }

  insertWebPasskey(row: WebPasskeyRow): void {
    this.db
      .prepare(
        `INSERT INTO web_passkeys (
          credential_id, rp_id, public_key_cose, cose_alg, sign_count, label,
          transports_json, backed_up, verified_assertion, created_at, last_used_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.credentialId,
        row.rpId,
        row.publicKeyCose,
        row.coseAlg,
        row.signCount,
        row.label,
        JSON.stringify(row.transports),
        row.backedUp ? 1 : 0,
        row.verifiedAssertion ? 1 : 0,
        row.createdAt,
        row.lastUsedAt,
        row.revokedAt
      );
  }

  updateWebPasskeyUsage(
    credentialId: string,
    input: { signCount: number; lastUsedAt: number; verifiedAssertion?: boolean; backedUp?: boolean }
  ): void {
    this.db
      .prepare(
        `UPDATE web_passkeys
         SET sign_count = ?, last_used_at = ?,
             verified_assertion = CASE WHEN ? = 1 THEN 1 ELSE verified_assertion END,
             backed_up = COALESCE(?, backed_up)
         WHERE credential_id = ?`
      )
      .run(
        input.signCount,
        input.lastUsedAt,
        input.verifiedAssertion ? 1 : 0,
        input.backedUp === undefined ? null : input.backedUp ? 1 : 0,
        credentialId
      );
  }

  revokeWebPasskey(credentialId: string, revokedAt = Date.now()): boolean {
    const res = this.db
      .prepare('UPDATE web_passkeys SET revoked_at = ? WHERE credential_id = ? AND revoked_at IS NULL')
      .run(revokedAt, credentialId);
    return Number(res.changes ?? 0) > 0;
  }

  revokeAllWebPasskeys(revokedAt = Date.now()): number {
    const res = this.db
      .prepare('UPDATE web_passkeys SET revoked_at = ? WHERE revoked_at IS NULL')
      .run(revokedAt);
    return Number(res.changes ?? 0);
  }

  private mapWebSessionRow(r: Record<string, unknown>): WebSessionRow {
    return {
      sessionId: String(r.session_id),
      tokenHash: String(r.token_hash),
      authMethod: r.auth_method === 'passkey' ? 'passkey' : 'password',
      credentialId: r.credential_id ? String(r.credential_id) : null,
      userAgent: String(r.user_agent ?? ''),
      remoteIp: String(r.remote_ip ?? ''),
      createdAt: Number(r.created_at),
      lastSeenAt: Number(r.last_seen_at),
      expiresAt: Number(r.expires_at),
      revokedAt: r.revoked_at === null || r.revoked_at === undefined ? null : Number(r.revoked_at),
    };
  }

  createWebSession(input: {
    sessionId: string;
    tokenHash: string;
    authMethod: 'password' | 'passkey';
    credentialId?: string | null;
    userAgent?: string;
    remoteIp?: string;
    createdAt: number;
    expiresAt: number;
  }): WebSessionRow {
    this.db
      .prepare(
        `INSERT INTO web_sessions (
          session_id, token_hash, auth_method, credential_id, user_agent, remote_ip,
          created_at, last_seen_at, expires_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        input.sessionId,
        input.tokenHash,
        input.authMethod,
        input.credentialId ?? null,
        (input.userAgent ?? '').slice(0, 512),
        (input.remoteIp ?? '').slice(0, 128),
        input.createdAt,
        input.createdAt,
        input.expiresAt
      );
    return {
      sessionId: input.sessionId,
      tokenHash: input.tokenHash,
      authMethod: input.authMethod,
      credentialId: input.credentialId ?? null,
      userAgent: (input.userAgent ?? '').slice(0, 512),
      remoteIp: (input.remoteIp ?? '').slice(0, 128),
      createdAt: input.createdAt,
      lastSeenAt: input.createdAt,
      expiresAt: input.expiresAt,
      revokedAt: null,
    };
  }

  getWebSessionByTokenHash(tokenHash: string): WebSessionRow | null {
    const row = this.db
      .prepare('SELECT * FROM web_sessions WHERE token_hash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;
    return row ? this.mapWebSessionRow(row) : null;
  }

  getWebSessionById(sessionId: string): WebSessionRow | null {
    const row = this.db
      .prepare('SELECT * FROM web_sessions WHERE session_id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? this.mapWebSessionRow(row) : null;
  }

  touchWebSession(sessionId: string, lastSeenAt: number): void {
    this.db
      .prepare('UPDATE web_sessions SET last_seen_at = ? WHERE session_id = ?')
      .run(lastSeenAt, sessionId);
  }

  listActiveWebSessions(nowMs = Date.now()): WebSessionRow[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM web_sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC'
      )
      .all(nowMs) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapWebSessionRow(r));
  }

  revokeWebSession(sessionId: string, revokedAt = Date.now()): boolean {
    const res = this.db
      .prepare('UPDATE web_sessions SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL')
      .run(revokedAt, sessionId);
    return Number(res.changes ?? 0) > 0;
  }

  revokeAllWebSessions(revokedAt = Date.now()): string[] {
    const active = this.db
      .prepare('SELECT session_id FROM web_sessions WHERE revoked_at IS NULL')
      .all() as Array<{ session_id: string }>;
    this.db
      .prepare('UPDATE web_sessions SET revoked_at = ? WHERE revoked_at IS NULL')
      .run(revokedAt);
    return active.map((r) => r.session_id);
  }

  createWebEnrollToken(row: WebEnrollTokenRow): void {
    this.db
      .prepare(
        `INSERT INTO web_enroll_tokens (
          token_hash, purpose, rp_id, label, activate_passkey_only, expires_at, consumed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(
        row.tokenHash,
        row.purpose,
        row.rpId,
        row.label,
        row.activatePasskeyOnly ? 1 : 0,
        row.expiresAt,
        row.createdAt
      );
  }

  getWebEnrollTokenByHash(tokenHash: string): WebEnrollTokenRow | null {
    const r = this.db
      .prepare('SELECT * FROM web_enroll_tokens WHERE token_hash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      tokenHash: String(r.token_hash),
      purpose: r.purpose === 'initial_passkey' ? 'initial_passkey' : 'add_passkey',
      rpId: r.rp_id ? String(r.rp_id) : null,
      label: r.label ? String(r.label) : null,
      activatePasskeyOnly: Number(r.activate_passkey_only) === 1,
      expiresAt: Number(r.expires_at),
      consumedAt: r.consumed_at === null || r.consumed_at === undefined ? null : Number(r.consumed_at),
      createdAt: Number(r.created_at),
    };
  }

  consumeWebEnrollToken(tokenHash: string, nowMs = Date.now()): boolean {
    const res = this.db
      .prepare(
        'UPDATE web_enroll_tokens SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?'
      )
      .run(nowMs, tokenHash, nowMs);
    return Number(res.changes ?? 0) > 0;
  }

  hasActiveWebEnrollToken(nowMs = Date.now()): boolean {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt FROM web_enroll_tokens WHERE consumed_at IS NULL AND expires_at > ?'
      )
      .get(nowMs) as { cnt: number } | undefined;
    return (row?.cnt ?? 0) > 0;
  }

  clearWebEnrollTokens(): void {
    this.db.prepare('DELETE FROM web_enroll_tokens').run();
  }
}
