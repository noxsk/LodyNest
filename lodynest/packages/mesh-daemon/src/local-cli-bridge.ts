import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  authorizeMeshRequest,
  grantCoversSession,
  listAuthorizedGrantsForAccount,
  sha256Hex,
  type DualClockSample,
  type HostLocalPolicy,
  type MeshGrant,
  type RequestedMeshAction,
  type VerifiedFreshnessAnchor,
  type VerifiedMeshState,
} from '../../mesh-core/src/index.ts';
import type { MeshSqliteStore } from './storage.ts';

export interface LocalWorkspaceDescriptor {
  workspaceId: string;
  name: string;
  slug: string;
}

export interface LocalSessionSummary {
  workspaceId: string;
  sessionId: string;
  title: string;
  status: 'idle' | 'running' | 'error';
  updatedAt: number;
  attachmentIds?: string[];
}

export interface LocalSessionMessage {
  turnId: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  createdAt: number;
  requesterAccountId?: string;
  requireOwnerToolApproval?: boolean;
}

export interface LocalCliHostAdapter {
  /** Returns local machineId & active local workspaces without migrating or restarting CLI. */
  getHostInfo(): Promise<{
    machineId: string;
    cliOnline: boolean;
    workspaces: LocalWorkspaceDescriptor[];
  }>;
  listSessions(workspaceId: string): Promise<LocalSessionSummary[]>;
  readSessionHistory(workspaceId: string, sessionId: string): Promise<LocalSessionMessage[]>;
  sendSessionChat(input: {
    workspaceId: string;
    sessionId: string;
    userTurnId: string;
    text: string;
    requesterAccountId: string;
    requireOwnerToolApproval?: boolean;
  }): Promise<{ accepted: true; userTurnId: string; sessionId: string }>;
  cancelSession(input: { workspaceId: string; sessionId: string }): Promise<{ cancelled: true }>;
  previewFile?(input: { workspaceId: string; sessionId: string; relativePath: string }): Promise<{
    content: string;
    mimeType: string;
  }>;
}

export interface UpstreamLocalRunFile {
  pid: number;
  socketPath: string;
  controlSocketPath: string;
  token?: string;
  version?: string;
  startedAt?: string;
  dataPlaneSocketPath?: string;
  /** Optional legacy alias supported for tests. */
  probeSocketPath?: string;
  /** Optional; upstream daemon.json omits machineId and exposes it via GET /healthz. */
  machineId?: string;
}

const LOCAL_IPC_TOKEN_HEADER = 'x-lody-local-token';
const LOCAL_CONTROL_HEADER = 'x-lody-local-control';
const LOCAL_IPC_MAX_RESPONSE_BODY_BYTES = 16 * 1024 * 1024; // 16 MiB

function unixSocketHttpRequest(input: {
  socketPath: string;
  token?: string;
  method: 'GET' | 'POST';
  pathname: string;
  isControlEndpoint?: boolean;
  body?: unknown;
  timeoutMs?: number;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = input.body !== undefined ? JSON.stringify(input.body) : undefined;
    const req = http.request(
      {
        socketPath: input.socketPath,
        path: input.pathname,
        method: input.method,
        headers: {
          ...(input.token ? { [LOCAL_IPC_TOKEN_HEADER]: input.token } : {}),
          ...(input.isControlEndpoint ? { [LOCAL_CONTROL_HEADER]: '1' } : {}),
          ...(payload !== undefined
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload)),
              }
            : {}),
        },
        timeout: input.timeoutMs ?? 10_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (c: Buffer) => {
          totalBytes += c.length;
          if (totalBytes > LOCAL_IPC_MAX_RESPONSE_BODY_BYTES) {
            req.destroy(new Error(`Local IPC response exceeds ${LOCAL_IPC_MAX_RESPONSE_BODY_BYTES} bytes`));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: Record<string, unknown> = {};
          try {
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            parsed = { raw: text };
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error(`Local IPC timeout on ${input.pathname}`)));
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function validateSafeRelativePreviewPath(relativePath: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
    throw new Error('Invalid relative file path');
  }
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error('Absolute file paths are forbidden');
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error('Path traversal segments are forbidden');
    }
  }
  return segments.join('/');
}

/**
 * Production adapter bridging directly to the running upstream Lody Local Mode
 * CLI daemon via its private `0600` `run/daemon.json` run-file & Unix sockets
 * (`socketPath` probe + `controlSocketPath` control).
 * Matches `packages/shared/src/node/local-ipc.ts` verbatim with zero upstream edits.
 */
export class UpstreamLocalCliIpcAdapter implements LocalCliHostAdapter {
  private readonly runFilePath: string;
  private cachedRunFile: UpstreamLocalRunFile | null = null;
  private cachedMachineId: string | null = null;

  constructor(options: { localDataDir: string; runFilePath?: string }) {
    this.runFilePath =
      options.runFilePath ?? path.join(options.localDataDir, 'run', 'daemon.json');
  }

  private loadRunFile(): UpstreamLocalRunFile {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(this.runFilePath);
    } catch {
      throw new Error(`Local Lody CLI daemon run-file not found at ${this.runFilePath}`);
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Refusing non-regular or symlink local IPC run-file: ${this.runFilePath}`);
    }
    if (process.platform !== 'win32' && typeof process.getuid === 'function') {
      const uid = process.getuid();
      if (stat.uid !== uid) {
        throw new Error(`Local IPC run-file not owned by current user (uid=${stat.uid})`);
      }
      const dirStat = fs.lstatSync(path.dirname(this.runFilePath));
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || dirStat.uid !== uid) {
        throw new Error('Local IPC run directory ownership check failed');
      }
    }
    const raw = JSON.parse(fs.readFileSync(this.runFilePath, 'utf8')) as Partial<UpstreamLocalRunFile>;
    const socketPath = raw.socketPath || raw.probeSocketPath;
    if (!socketPath || !raw.controlSocketPath) {
      throw new Error('Malformed local Lody CLI daemon run-file');
    }
    const normalized: UpstreamLocalRunFile = {
      pid: typeof raw.pid === 'number' ? raw.pid : 0,
      socketPath,
      controlSocketPath: raw.controlSocketPath,
      ...(raw.token ? { token: raw.token } : {}),
      ...(raw.version ? { version: raw.version } : {}),
      ...(raw.startedAt ? { startedAt: raw.startedAt } : {}),
      ...(raw.dataPlaneSocketPath ? { dataPlaneSocketPath: raw.dataPlaneSocketPath } : {}),
      ...(raw.machineId ? { machineId: raw.machineId } : {}),
    };
    this.cachedRunFile = normalized;
    if (normalized.machineId) this.cachedMachineId = normalized.machineId;
    return normalized;
  }

  private async resolveMachineId(rf: UpstreamLocalRunFile): Promise<string> {
    if (rf.machineId) {
      this.cachedMachineId = rf.machineId;
      return rf.machineId;
    }
    if (this.cachedMachineId) return this.cachedMachineId;
    const health = await unixSocketHttpRequest({
      socketPath: rf.socketPath,
      token: rf.token,
      method: 'GET',
      pathname: '/healthz',
      timeoutMs: 3_000,
    });
    if (health.status === 200 && typeof health.body.machineId === 'string' && health.body.machineId) {
      this.cachedMachineId = health.body.machineId;
      return health.body.machineId;
    }
    throw new Error('Could not resolve machineId from local CLI /healthz');
  }

  async getHostInfo(): Promise<{
    machineId: string;
    cliOnline: boolean;
    workspaces: LocalWorkspaceDescriptor[];
  }> {
    try {
      const rf = this.loadRunFile();
      const health = await unixSocketHttpRequest({
        socketPath: rf.socketPath,
        token: rf.token,
        method: 'GET',
        pathname: '/healthz',
        timeoutMs: 3_000,
      });
      const machineId =
        (typeof health.body.machineId === 'string' && health.body.machineId) ||
        rf.machineId ||
        this.cachedMachineId ||
        'local-offline';
      if (health.status !== 200) {
        return { machineId, cliOnline: false, workspaces: [] };
      }
      this.cachedMachineId = machineId;
      const stateRes = await unixSocketHttpRequest({
        socketPath: rf.socketPath,
        token: rf.token,
        method: 'GET',
        pathname: '/state',
        timeoutMs: 3_000,
      });
      const rawWorkspaces = Array.isArray(stateRes.body.workspaces)
        ? (stateRes.body.workspaces as Array<{ id?: string; workspaceId?: string; name?: string; slug?: string }>)
        : [];
      const workspaces: LocalWorkspaceDescriptor[] = rawWorkspaces
        .map((w) => ({
          workspaceId: w.workspaceId ?? w.id ?? '',
          name: w.name ?? 'Local',
          slug: w.slug ?? 'local',
        }))
        .filter((w) => Boolean(w.workspaceId));
      return { machineId, cliOnline: true, workspaces };
    } catch {
      return {
        machineId: this.cachedMachineId ?? this.cachedRunFile?.machineId ?? 'local-offline',
        cliOnline: false,
        workspaces: [],
      };
    }
  }

  async listSessions(workspaceId: string): Promise<LocalSessionSummary[]> {
    const rf = this.loadRunFile();
    const machineId = await this.resolveMachineId(rf);
    const res = await unixSocketHttpRequest({
      socketPath: rf.controlSocketPath,
      token: rf.token,
      method: 'POST',
      pathname: '/machine-rpc',
      isControlEndpoint: true,
      body: {
        machineId,
        workspaceId,
        method: 'session/live-status',
        params: {},
      },
    });
    if (res.status !== 200 || !Array.isArray(res.body.sessions)) return [];
    return (res.body.sessions as Array<Record<string, unknown>>).map((s) => ({
      workspaceId,
      sessionId: String(s.sessionId ?? s.id ?? ''),
      title: String(s.title ?? 'Session'),
      status: (s.status === 'running' ? 'running' : 'idle') as 'idle' | 'running',
      updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : Date.now(),
    }));
  }

  async readSessionHistory(workspaceId: string, sessionId: string): Promise<LocalSessionMessage[]> {
    const rf = this.loadRunFile();
    const machineId = await this.resolveMachineId(rf);
    const res = await unixSocketHttpRequest({
      socketPath: rf.controlSocketPath,
      token: rf.token,
      method: 'POST',
      pathname: '/machine-rpc',
      isControlEndpoint: true,
      body: {
        machineId,
        workspaceId,
        method: 'session/history-read',
        params: { sessionId, limit: 200 },
      },
    });
    if (res.status !== 200) {
      throw new Error(`session/history-read failed (HTTP ${res.status})`);
    }
    const items = Array.isArray(res.body.items)
      ? (res.body.items as Array<Record<string, unknown>>)
      : [];
    return items.map((item, idx) => ({
      turnId: String(item.id ?? item.turnId ?? `turn_${idx}`),
      role: (item.role === 'assistant' || item.role === 'system' ? item.role : 'user') as
        | 'user'
        | 'assistant'
        | 'system',
      text: String(item.text ?? item.content ?? ''),
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
    }));
  }

  async sendSessionChat(input: {
    workspaceId: string;
    sessionId: string;
    userTurnId: string;
    text: string;
    requesterAccountId: string;
    requireOwnerToolApproval?: boolean;
  }): Promise<{ accepted: true; userTurnId: string; sessionId: string }> {
    const rf = this.loadRunFile();
    const machineId = await this.resolveMachineId(rf);
    const res = await unixSocketHttpRequest({
      socketPath: rf.controlSocketPath,
      token: rf.token,
      method: 'POST',
      pathname: '/session-control',
      isControlEndpoint: true,
      body: {
        type: 'session/chat',
        machineId,
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        userTurnId: input.userTurnId,
        message: input.text,
        ...(input.requireOwnerToolApproval ? { requireOwnerToolApproval: true } : {}),
      },
    });
    if (res.status !== 200 || res.body.ok === false) {
      throw new Error(`Local CLI rejected session/chat: ${JSON.stringify(res.body)}`);
    }
    return { accepted: true, userTurnId: input.userTurnId, sessionId: input.sessionId };
  }

  async cancelSession(input: { workspaceId: string; sessionId: string }): Promise<{ cancelled: true }> {
    const rf = this.loadRunFile();
    const machineId = await this.resolveMachineId(rf);
    const res = await unixSocketHttpRequest({
      socketPath: rf.controlSocketPath,
      token: rf.token,
      method: 'POST',
      pathname: '/session-control',
      isControlEndpoint: true,
      body: {
        type: 'session/cancel',
        machineId,
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
      },
    });
    if (res.status !== 200 || res.body.ok === false) {
      throw new Error(`Local CLI rejected session/cancel: ${JSON.stringify(res.body)}`);
    }
    return { cancelled: true };
  }
}

export interface HostBridgeDeps {
  store: MeshSqliteStore;
  localHostAdapter: LocalCliHostAdapter;
  getHostDeviceId: () => string;
  getVerifiedState: () => VerifiedMeshState;
  getFreshnessAnchor: () => VerifiedFreshnessAnchor | null;
  getBootId: () => string;
  getClock: () => DualClockSample;
  getHostPolicy: () => HostLocalPolicy;
  isHostActiveCenter: () => boolean;
}

/**
 * Host-side Mesh enforcement & execution-dedup gateway sitting strictly in front
 * of the private local CLI IPC sockets:
 * - Enforces same-account vs cross-account MeshGrant & freshness on EVERY call.
 * - Dynamically projects ONLY authorized sessions + minimal workspace stub to teammates.
 * - Claims every mutating/execution request in `MeshSqliteStore.execution_journal`
 *   so path switches & retries execute strictly once with deterministic `userTurnId`.
 */
export class MeshHostCliSidecar {
  private readonly deps: HostBridgeDeps;

  constructor(deps: HostBridgeDeps) {
    this.deps = deps;
  }

  private checkAuth(input: {
    requesterDeviceId: string;
    workspaceId: string;
    sessionId?: string;
    requestedExecutionEpoch?: number;
    action: RequestedMeshAction;
  }) {
    const auth = authorizeMeshRequest({
      state: this.deps.getVerifiedState(),
      hostDeviceId: this.deps.getHostDeviceId(),
      requesterDeviceId: input.requesterDeviceId,
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      requestedExecutionEpoch: input.requestedExecutionEpoch,
      action: input.action,
      freshnessAnchor: this.deps.getFreshnessAnchor(),
      now: this.deps.getClock(),
      currentBootId: this.deps.getBootId(),
      hostPolicy: this.deps.getHostPolicy(),
      hostIsActiveCenter: this.deps.isHostActiveCenter(),
    });
    if (!auth.allowed) {
      const err = new Error(`Mesh authorization refused: ${auth.reason}`) as Error & { code: string };
      err.code = auth.reason ?? 'unauthorized';
      throw err;
    }
    return auth;
  }

  async handleRpc(req: {
    requestId: string;
    method: string;
    params: unknown;
    remoteDeviceId: string;
    emitProgress: (data: unknown) => void;
  }): Promise<unknown> {
    const params = (req.params ?? {}) as Record<string, unknown>;
    const state = this.deps.getVerifiedState();
    const hostDeviceId = this.deps.getHostDeviceId();
    const hostPolicy = this.deps.getHostPolicy();
    if (hostPolicy.blockedDeviceIds.has(req.remoteDeviceId)) {
      const err = new Error('Peer device is locally blocked') as Error & { code: string };
      err.code = 'peer_locally_blocked';
      throw err;
    }
    const hostDev = state.devices.get(hostDeviceId);
    const reqDev = state.devices.get(req.remoteDeviceId);
    if (!hostDev || !hostDev.active || !reqDev || !reqDev.active) {
      const err = new Error('Peer device inactive or unknown') as Error & { code: string };
      err.code = 'requester_device_inactive';
      throw err;
    }
    const reqAcc = state.accounts.get(reqDev.accountId);
    const teamRow = this.deps.store.getTeamAccountById(reqDev.accountId);
    if (
      !reqAcc ||
      !reqAcc.active ||
      reqAcc.membershipId !== reqDev.membershipId ||
      (teamRow && teamRow.status !== 'active')
    ) {
      const err = new Error('Requester account is inactive or suspended') as Error & { code: string };
      err.code = 'requester_account_inactive';
      throw err;
    }

    // Status query for a previous requestId (still requires auth on the original workspace/session!)
    if (req.method === 'request/status') {
      const targetReqId = String(params.requestId ?? '');
      const entry = this.deps.store.getExecutionEntry(targetReqId);
      if (!entry || entry.requesterDeviceId !== req.remoteDeviceId) {
        return { found: false };
      }
      this.checkAuth({
        requesterDeviceId: req.remoteDeviceId,
        workspaceId: entry.workspaceId,
        sessionId: entry.sessionId,
        action: 'read',
      });
      return {
        found: true,
        status: entry.status,
        deterministicTurnId: entry.deterministicTurnId,
        result: entry.resultJson ? JSON.parse(entry.resultJson) : null,
        errorCode: entry.errorCode,
      };
    }

    // Filtered workspace & session directory projection (zero ungranted title leaks!)
    if (req.method === 'mesh/list-workspaces') {
      const isSameAccount = reqDev.accountId === hostDev.accountId;
      // Enforce freshness & blocklist BEFORE probing the local CLI daemon!
      if (isSameAccount) {
        this.checkAuth({
          requesterDeviceId: req.remoteDeviceId,
          workspaceId: '__directory_probe__',
          action: 'read',
        });
      } else {
        const grants: MeshGrant[] = listAuthorizedGrantsForAccount({
          state,
          hostDeviceId,
          granteeAccountId: reqDev.accountId,
          nowWallMs: this.deps.getClock().wallMs,
        }).filter((g) => g.capabilities.read);
        if (grants.length === 0) {
          return { hostDeviceId, cliOnline: false, workspaces: [] };
        }
        // Verify cross-account 15m freshness anchor before calling localHostAdapter
        this.checkAuth({
          requesterDeviceId: req.remoteDeviceId,
          workspaceId: grants[0]!.scope.workspaceId,
          action: 'read',
        });
      }

      const info = await this.deps.localHostAdapter.getHostInfo();

      if (isSameAccount) {
        const result = [];
        for (const ws of info.workspaces) {
          this.checkAuth({
            requesterDeviceId: req.remoteDeviceId,
            workspaceId: ws.workspaceId,
            action: 'read',
          });
          const sessions = await this.deps.localHostAdapter.listSessions(ws.workspaceId);
          result.push({
            ...ws,
            hostDeviceId,
            cliOnline: info.cliOnline,
            sessions,
          });
        }
        return { hostDeviceId, cliOnline: info.cliOnline, workspaces: result };
      }

      // Cross-account: project ONLY granted workspaces & granted sessions (minimal workspace stub!)
      const grants: MeshGrant[] = listAuthorizedGrantsForAccount({
        state,
        hostDeviceId,
        granteeAccountId: reqDev.accountId,
        nowWallMs: this.deps.getClock().wallMs,
      }).filter((g) => g.capabilities.read);

      const projected = [];
      for (const ws of info.workspaces) {
        const wsGrants = grants.filter((g) => g.scope.workspaceId === ws.workspaceId);
        if (wsGrants.length === 0) continue;
        this.checkAuth({
          requesterDeviceId: req.remoteDeviceId,
          workspaceId: ws.workspaceId,
          action: 'read',
        });
        const allSessions = await this.deps.localHostAdapter.listSessions(ws.workspaceId);
        const visibleSessions = allSessions.filter((s) =>
          wsGrants.some((g) => grantCoversSession(g, ws.workspaceId, s.sessionId))
        );
        projected.push({
          workspaceId: ws.workspaceId,
          name: ws.name,
          slug: ws.slug,
          hostDeviceId,
          cliOnline: info.cliOnline,
          minimalStub: true,
          sessions: visibleSessions,
        });
      }
      return { hostDeviceId, cliOnline: info.cliOnline, workspaces: projected };
    }

    if (req.method === 'session/history-read') {
      const workspaceId = String(params.workspaceId ?? '');
      const sessionId = String(params.sessionId ?? '');
      this.checkAuth({
        requesterDeviceId: req.remoteDeviceId,
        workspaceId,
        sessionId,
        action: 'read',
      });
      const history = await this.deps.localHostAdapter.readSessionHistory(workspaceId, sessionId);
      return { workspaceId, sessionId, history };
    }

    if (req.method === 'session/chat' || req.method === 'session/dispatch-turn') {
      const workspaceId = String(params.workspaceId ?? '');
      const sessionId = String(params.sessionId ?? '');
      const text = String(params.text ?? '');
      const rawEpoch = params.executionEpoch;
      if (
        rawEpoch !== undefined &&
        (typeof rawEpoch !== 'number' || !Number.isSafeInteger(rawEpoch) || rawEpoch < 0)
      ) {
        const err = new Error('Invalid executionEpoch') as Error & { code: string };
        err.code = 'invalid_execution_epoch';
        throw err;
      }
      const executionEpoch = rawEpoch ?? 0;

      const auth = this.checkAuth({
        requesterDeviceId: req.remoteDeviceId,
        workspaceId,
        sessionId,
        requestedExecutionEpoch: executionEpoch,
        action: 'execute',
      });

      const payloadSha256 = sha256Hex(
        JSON.stringify({ workspaceId, sessionId, text, executionEpoch })
      );
      const claimed = this.deps.store.claimExecution({
        requestId: req.requestId,
        networkId: state.networkId,
        targetDeviceId: hostDeviceId,
        requesterDeviceId: req.remoteDeviceId,
        workspaceId,
        sessionId,
        executionEpoch,
        method: req.method,
        payloadSha256,
      });

      if (claimed.outcome === 'conflict') {
        const err = new Error('Request ID conflict with mismatched payload') as Error & { code: string };
        err.code = 'request_payload_conflict';
        throw err;
      }
      if (claimed.outcome === 'duplicate') {
        if (claimed.entry.status === 'completed' && claimed.entry.resultJson) {
          return {
            ...(JSON.parse(claimed.entry.resultJson) as Record<string, unknown>),
            deduplicated: true,
          };
        }
        return {
          status: claimed.entry.status,
          userTurnId: claimed.entry.deterministicTurnId,
          deduplicated: true,
        };
      }

      req.emitProgress({ status: 'delivered', requestId: req.requestId });
      req.emitProgress({
        status: 'started',
        requestId: req.requestId,
        userTurnId: claimed.entry.deterministicTurnId,
      });

      try {
        const execRes = await this.deps.localHostAdapter.sendSessionChat({
          workspaceId,
          sessionId,
          userTurnId: claimed.entry.deterministicTurnId,
          text,
          requesterAccountId: reqDev.accountId,
          requireOwnerToolApproval: auth.requireOwnerToolApproval,
        });
        const finalResult = {
          status: 'completed' as const,
          requestId: req.requestId,
          userTurnId: execRes.userTurnId,
          sessionId: execRes.sessionId,
          requireOwnerToolApproval: auth.requireOwnerToolApproval === true,
        };
        this.deps.store.completeExecution(req.requestId, finalResult);
        return finalResult;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.deps.store.rejectExecution(req.requestId, 'execution_failed', msg);
        throw err;
      }
    }

    if (req.method === 'session/cancel') {
      const workspaceId = String(params.workspaceId ?? '');
      const sessionId = String(params.sessionId ?? '');
      const rawEpoch = params.executionEpoch;
      if (
        rawEpoch !== undefined &&
        (typeof rawEpoch !== 'number' || !Number.isSafeInteger(rawEpoch) || rawEpoch < 0)
      ) {
        const err = new Error('Invalid executionEpoch') as Error & { code: string };
        err.code = 'invalid_execution_epoch';
        throw err;
      }
      this.checkAuth({
        requesterDeviceId: req.remoteDeviceId,
        workspaceId,
        sessionId,
        requestedExecutionEpoch: rawEpoch,
        action: 'execute',
      });
      return await this.deps.localHostAdapter.cancelSession({ workspaceId, sessionId });
    }

    if (req.method === 'file/preview') {
      const workspaceId = String(params.workspaceId ?? '');
      const sessionId = String(params.sessionId ?? '');
      const relativePath = validateSafeRelativePreviewPath(String(params.relativePath ?? ''));
      this.checkAuth({
        requesterDeviceId: req.remoteDeviceId,
        workspaceId,
        sessionId,
        action: 'hostFiles',
      });
      if (!this.deps.localHostAdapter.previewFile) {
        const err = new Error('File preview unsupported by local host') as Error & { code: string };
        err.code = 'unsupported';
        throw err;
      }
      return await this.deps.localHostAdapter.previewFile({
        workspaceId,
        sessionId,
        relativePath,
      });
    }

    const err = new Error(`Unknown Mesh host RPC method: ${req.method}`) as Error & { code: string };
    err.code = 'method_not_found';
    throw err;
  }
}
