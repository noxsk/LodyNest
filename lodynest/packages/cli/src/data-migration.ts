import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  readProfilesStore,
  resolveLocalModePaths,
  resolveLodyNestHome,
} from './profiles.ts';

export type MigrationCategory =
  | 'conversations'
  | 'dailyNotes'
  | 'catalog'
  | 'schedules'
  | 'tasks'
  | 'comments'
  | 'files';

export type ConflictReason =
  | 'divergent-history'
  | 'unrelated-same-id'
  | 'deleted-in-target'
  | 'catalog-value-conflict'
  | 'file-content-conflict';

export type ConflictResolution = 'merge' | 'keep-source' | 'keep-target' | 'keep-both';

export interface DataInstallationWorkspaceSummary {
  workspaceId: string;
  name: string;
  slug: string;
  conversations: number;
  dailyNotes: number;
  schedules: number;
  tasks: number;
  catalogEntries: number;
  repoExists: boolean;
}

export interface DataInstallationInfo {
  id: string;
  kind: 'lody' | 'lodynest';
  label: string;
  dataDir: string;
  electronUserDataDir?: string;
  exists: boolean;
  daemonRunning: boolean;
  daemonPid: number | null;
  workspaces: DataInstallationWorkspaceSummary[];
  fileCount: number;
}

export interface DataMigrationConflict {
  id: string;
  category: MigrationCategory;
  label: string;
  reason: ConflictReason;
  sourceSummary: string;
  targetSummary: string;
  allowedResolutions: ConflictResolution[];
  defaultResolution: ConflictResolution;
  /** Internal routing metadata preserved for execution. */
  docId?: string;
  flockDocId?: string;
  encodedKey?: string;
  relativePath?: string;
}

export interface DataMigrationCategoryCounts {
  category: MigrationCategory;
  add: number;
  merge: number;
  unchanged: number;
  conflicts: number;
}

export interface DataMigrationPlan {
  planId: string;
  sourceDir: string;
  targetDir: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  sourceWorkspaceName: string;
  targetWorkspaceName: string;
  targetWillInitialize: boolean;
  sourceDaemonRunning: boolean;
  targetDaemonRunning: boolean;
  includeFiles: boolean;
  counts: DataMigrationCategoryCounts[];
  totals: {
    add: number;
    merge: number;
    unchanged: number;
    conflicts: number;
  };
  conflicts: DataMigrationConflict[];
  warnings: string[];
}

export interface DataMigrationApplyInput {
  sourceDir: string;
  targetDir: string;
  sourceWorkspaceId?: string;
  targetWorkspaceId?: string;
  includeFiles?: boolean;
  resolutions?: Record<string, ConflictResolution>;
  defaultConflictResolution?: ConflictResolution;
  /** Only set true when executing during clean pre-engine relaunch or verified offline target. */
  allowLiveTarget?: boolean;
}

export interface DataMigrationResult {
  ok: true;
  sourceDir: string;
  targetDir: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  backupDir: string | null;
  applied: {
    added: number;
    merged: number;
    overwritten: number;
    keptBoth: number;
    skipped: number;
    filesCopied: number;
  };
  conflictsResolved: number;
  finishedAt: string;
}

interface LoroDocLike {
  import(bytes: Uint8Array): unknown;
  export(options: { mode: 'snapshot' }): Uint8Array;
  oplogVersion(): { toJSON(): Map<string, number> | Record<string, number> };
  getMap(name: string): { get(key: string): unknown };
  free(): void;
}

interface FlockExportBundle {
  version?: unknown;
  entries: Record<string, unknown>;
}

interface FlockLike {
  importFile(bytes: Uint8Array): void;
  importJson(bundle: FlockExportBundle): void;
  exportFile(): Uint8Array;
  exportJson(): FlockExportBundle;
  scan(): Array<{ key: unknown[]; value: unknown }>;
  get(key: readonly unknown[]): unknown;
  put(key: readonly unknown[], value: unknown): void;
  delete(key: readonly unknown[]): void;
  isEmpty(): boolean;
}

interface CrdtRuntime {
  LoroDoc: new () => LoroDocLike;
  Flock: {
    new (): FlockLike;
    fromFile(bytes: Uint8Array): FlockLike;
  };
}

let cachedCrdtRuntime: CrdtRuntime | null = null;

function resolveCrdtRuntime(): CrdtRuntime {
  if (cachedCrdtRuntime) return cachedCrdtRuntime;

  const anchorCandidates: string[] = [];
  const envCrdtDir = process.env.LODYNEST_CRDT_NODE_MODULES?.trim();
  if (envCrdtDir && fs.existsSync(envCrdtDir)) {
    anchorCandidates.push(
      path.join(envCrdtDir, 'package.json'),
      path.join(envCrdtDir, '_anchor.cjs')
    );
  }
  if (typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0) {
    anchorCandidates.push(
      path.join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'cli', 'index.js')
    );
  }
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    anchorCandidates.push(
      path.resolve(__dirname, '../../resources/cli/index.js'),
      path.resolve(__dirname, '../../../../apps/cli/package.json'),
      path.resolve(__dirname, '../../../../../apps/cli/package.json')
    );
  }
  try {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    anchorCandidates.push(
      path.resolve(thisDir, '../../../../apps/cli/package.json'),
      path.resolve(thisDir, '../../../../../apps/cli/package.json'),
      path.resolve(thisDir, '../../../apps/cli/package.json')
    );
  } catch {
    // Ignore in CJS bundle contexts.
  }
  anchorCandidates.push(path.join(process.cwd(), 'package.json'));

  let LoroDoc: CrdtRuntime['LoroDoc'] | null = null;
  let Flock: CrdtRuntime['Flock'] | null = null;

  for (const anchor of anchorCandidates) {
    if (!fs.existsSync(anchor) && !fs.existsSync(path.dirname(anchor))) continue;
    try {
      const req = createRequire(anchor);
      if (!LoroDoc) {
        try {
          const mod = req('loro-crdt') as { LoroDoc?: CrdtRuntime['LoroDoc'] };
          if (mod?.LoroDoc) LoroDoc = mod.LoroDoc;
        } catch {
          // Try next anchor
        }
      }
      if (!Flock) {
        try {
          const mod = req('@loro-dev/flock-wasm') as { Flock?: CrdtRuntime['Flock'] };
          if (mod?.Flock) Flock = mod.Flock;
        } catch {
          // Try next anchor
        }
      }
      if (LoroDoc && Flock) break;
    } catch {
      // Try next anchor
    }
  }

  if (!LoroDoc || !Flock) {
    throw new Error(
      `[lodynest-migration] Missing CRDT runtime modules (${[
        !LoroDoc ? 'loro-crdt' : null,
        !Flock ? '@loro-dev/flock-wasm' : null,
      ]
        .filter(Boolean)
        .join(', ')}).`
    );
  }

  cachedCrdtRuntime = { LoroDoc, Flock };
  return cachedCrdtRuntime;
}

const FLOCK_MAGIC_V1 = [70, 76, 79, 75]; // FLOK
const FLOCK_MAGIC_V2 = [70, 76, 75, 50]; // FLK2
const textDecoder = new TextDecoder();

function isFlockBinary(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const v2 = FLOCK_MAGIC_V2.every((b, i) => bytes[i] === b);
  const v1 = FLOCK_MAGIC_V1.every((b, i) => bytes[i] === b);
  return v1 || v2;
}

function hydrateFlock(
  runtime: CrdtRuntime,
  snapshot: Uint8Array | null,
  updates: Uint8Array[]
): FlockLike {
  const flock = new runtime.Flock();
  const applyBytes = (bytes: Uint8Array) => {
    if (bytes.length === 0) return;
    if (isFlockBinary(bytes)) {
      flock.importFile(bytes);
    } else {
      const parsed = JSON.parse(textDecoder.decode(bytes)) as FlockExportBundle;
      flock.importJson(parsed);
    }
  };
  if (snapshot) applyBytes(snapshot);
  for (const u of updates) applyBytes(u);
  return flock;
}

function getVersionMap(doc: LoroDocLike): Map<string, number> {
  const raw = doc.oplogVersion().toJSON();
  if (raw instanceof Map) {
    return new Map(raw.entries());
  }
  return new Map(Object.entries(raw as Record<string, number>));
}

function versionCovers(a: Map<string, number>, b: Map<string, number>): boolean {
  for (const [peer, counter] of b) {
    if ((a.get(peer) ?? 0) < counter) return false;
  }
  return true;
}

function hasSharedPeer(a: Map<string, number>, b: Map<string, number>): boolean {
  for (const peer of a.keys()) {
    if (b.has(peer)) return true;
  }
  return false;
}

function classifyDocCategory(docId: string): MigrationCategory | null {
  if (docId.startsWith('session-comment-')) return 'comments';
  if (docId.startsWith('preview-comment-')) return 'comments';
  if (docId.startsWith('session-')) return 'conversations';
  if (docId.startsWith('today-')) return 'dailyNotes';
  if (docId.startsWith('schedule-')) return 'schedules';
  if (docId.startsWith('task-')) return 'tasks';
  // Machine & agent-config docs stay bound to their local machine identity
  if (docId.startsWith('machine-') || docId.startsWith('agent-')) return null;
  return null;
}

function classifyFlockSuffix(
  flockDocId: string,
  workspaceId: string
): { suffix: 'wf:workspace' | 'sr' | 'ti'; category: MigrationCategory } | null {
  const prefix = `${workspaceId}:`;
  if (!flockDocId.startsWith(prefix)) return null;
  const suffix = flockDocId.slice(prefix.length);
  if (suffix === 'wf:workspace') return { suffix: 'wf:workspace', category: 'catalog' };
  if (suffix === 'sr') return { suffix: 'sr', category: 'schedules' };
  if (suffix === 'ti') return { suffix: 'ti', category: 'tasks' };
  // Exclude ephemeral file indexes (`fi:*`, `fis:*`) and machine-specific catalogs (`mf:*`)
  return null;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export function checkDataDirDaemonStatus(dataDir: string): {
  running: boolean;
  pid: number | null;
} {
  const daemonJson = path.join(dataDir, 'run', 'daemon.json');
  if (!fs.existsSync(daemonJson)) {
    return { running: false, pid: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(daemonJson, 'utf8')) as { pid?: unknown };
    const pid = typeof parsed.pid === 'number' ? parsed.pid : null;
    if (pid !== null && isProcessAlive(pid)) {
      return { running: true, pid };
    }
  } catch {
    // Ignore malformed stale daemon.json
  }
  return { running: false, pid: null };
}

function readWorkspaceCatalog(dataDir: string): {
  workspaces: Array<{ workspaceId: string; name: string; slug: string }>;
  userId?: string;
  machineId?: string;
  machineName?: string;
} {
  const catalogPath = path.join(dataDir, 'workspace-catalog.json');
  const results: Array<{ workspaceId: string; name: string; slug: string }> = [];
  let userId: string | undefined;
  let machineId: string | undefined;
  let machineName: string | undefined;

  if (fs.existsSync(catalogPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as {
        identity?: { userId?: string };
        machine?: { machineId?: string; machineName?: string };
        workspaces?: Array<{ workspaceId?: string; name?: string; slug?: string }>;
      };
      userId = parsed.identity?.userId;
      machineId = parsed.machine?.machineId;
      machineName = parsed.machine?.machineName;
      for (const ws of parsed.workspaces ?? []) {
        if (typeof ws.workspaceId === 'string' && ws.workspaceId) {
          results.push({
            workspaceId: ws.workspaceId,
            name: typeof ws.name === 'string' && ws.name ? ws.name : ws.workspaceId,
            slug: typeof ws.slug === 'string' && ws.slug ? ws.slug : 'local',
          });
        }
      }
    } catch {
      // Fall back to loro-repo directory discovery
    }
  }

  const loroRepoDir = path.join(dataDir, 'loro-repo');
  if (fs.existsSync(loroRepoDir)) {
    for (const entry of fs.readdirSync(loroRepoDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sqlitePath = path.join(loroRepoDir, entry.name, 'repo.sqlite3');
      if (!fs.existsSync(sqlitePath)) continue;
      if (!results.some((ws) => ws.workspaceId === entry.name)) {
        results.push({ workspaceId: entry.name, name: entry.name, slug: 'local' });
      }
    }
  }

  return { workspaces: results, userId, machineId, machineName };
}

interface HydratedWorkspace {
  workspaceId: string;
  meta: FlockLike;
  docs: Map<string, { bytes: Uint8Array; updatedAt: number }>;
  flocks: Map<string, { flock: FlockLike; updatedAt: number }>;
}

/**
 * Safely copies SQLite database + WAL/SHM into an ephemeral temp directory before
 * reading so live databases are never locked, modified, or read mid-checkpoint.
 */
function withSafeSqliteCopy<T>(sqlitePath: string, fn: (db: DatabaseSync) => T): T {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-mig-ro-'));
  try {
    const destDb = path.join(tmpDir, 'repo.sqlite3');
    fs.copyFileSync(sqlitePath, destDb);
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${sqlitePath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        fs.copyFileSync(sidecar, `${destDb}${suffix}`);
      }
    }
    const db = new DatabaseSync(destDb);
    try {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Not in WAL mode or already clean
      }
      return fn(db);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function hydrateWorkspaceFromSqlite(
  runtime: CrdtRuntime,
  sqlitePath: string,
  workspaceId: string
): HydratedWorkspace {
  return withSafeSqliteCopy(sqlitePath, (db) => {
    const tables = new Set(
      (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    );

    const metaSnapRow = tables.has('meta_snapshot')
      ? (db.prepare('SELECT snapshot FROM meta_snapshot LIMIT 1').get() as
          | { snapshot: Uint8Array }
          | undefined)
      : undefined;
    const metaUpdates = tables.has('meta_updates')
      ? (
          db.prepare('SELECT update_data FROM meta_updates ORDER BY id').all() as Array<{
            update_data: Uint8Array;
          }>
        ).map((r) => new Uint8Array(r.update_data))
      : [];
    const meta = hydrateFlock(
      runtime,
      metaSnapRow ? new Uint8Array(metaSnapRow.snapshot) : null,
      metaUpdates
    );

    const docs = new Map<string, { bytes: Uint8Array; updatedAt: number }>();
    if (tables.has('docs')) {
      const docIds = new Set<string>();
      const snapMap = new Map<string, { snapshot: Uint8Array; updatedAt: number }>();
      for (const row of db.prepare('SELECT doc_id, snapshot, updated_at FROM docs').all() as Array<{
        doc_id: string;
        snapshot: Uint8Array;
        updated_at: number;
      }>) {
        docIds.add(row.doc_id);
        snapMap.set(row.doc_id, {
          snapshot: new Uint8Array(row.snapshot),
          updatedAt: Number(row.updated_at || 0),
        });
      }
      const updatesByDoc = new Map<string, { data: Uint8Array[]; maxAt: number }>();
      if (tables.has('doc_updates')) {
        for (const row of db
          .prepare('SELECT doc_id, update_data, created_at FROM doc_updates ORDER BY id')
          .all() as Array<{
          doc_id: string;
          update_data: Uint8Array;
          created_at: number;
        }>) {
          docIds.add(row.doc_id);
          const entry = updatesByDoc.get(row.doc_id) ?? { data: [], maxAt: 0 };
          entry.data.push(new Uint8Array(row.update_data));
          entry.maxAt = Math.max(entry.maxAt, Number(row.created_at || 0));
          updatesByDoc.set(row.doc_id, entry);
        }
      }

      for (const docId of docIds) {
        const snap = snapMap.get(docId);
        const upd = updatesByDoc.get(docId);
        const doc = new runtime.LoroDoc();
        try {
          if (snap) doc.import(snap.snapshot);
          if (upd) {
            for (const u of upd.data) doc.import(u);
          }
          const bytes = doc.export({ mode: 'snapshot' });
          docs.set(docId, {
            bytes,
            updatedAt: Math.max(snap?.updatedAt ?? 0, upd?.maxAt ?? 0),
          });
        } finally {
          doc.free();
        }
      }
    }

    const flocks = new Map<string, { flock: FlockLike; updatedAt: number }>();
    if (tables.has('flock_docs')) {
      const flockIds = new Set<string>();
      const snapMap = new Map<string, { snapshot: Uint8Array; updatedAt: number }>();
      for (const row of db
        .prepare('SELECT flock_doc_id, snapshot, updated_at FROM flock_docs')
        .all() as Array<{
        flock_doc_id: string;
        snapshot: Uint8Array;
        updated_at: number;
      }>) {
        flockIds.add(row.flock_doc_id);
        snapMap.set(row.flock_doc_id, {
          snapshot: new Uint8Array(row.snapshot),
          updatedAt: Number(row.updated_at || 0),
        });
      }
      const updatesByFlock = new Map<string, { data: Uint8Array[]; maxAt: number }>();
      if (tables.has('flock_doc_updates')) {
        for (const row of db
          .prepare('SELECT flock_doc_id, update_data, created_at FROM flock_doc_updates ORDER BY id')
          .all() as Array<{
          flock_doc_id: string;
          update_data: Uint8Array;
          created_at: number;
        }>) {
          flockIds.add(row.flock_doc_id);
          const entry = updatesByFlock.get(row.flock_doc_id) ?? { data: [], maxAt: 0 };
          entry.data.push(new Uint8Array(row.update_data));
          entry.maxAt = Math.max(entry.maxAt, Number(row.created_at || 0));
          updatesByFlock.set(row.flock_doc_id, entry);
        }
      }
      for (const flockDocId of flockIds) {
        const snap = snapMap.get(flockDocId);
        const upd = updatesByFlock.get(flockDocId);
        const flock = hydrateFlock(runtime, snap?.snapshot ?? null, upd?.data ?? []);
        flocks.set(flockDocId, {
          flock,
          updatedAt: Math.max(snap?.updatedAt ?? 0, upd?.maxAt ?? 0),
        });
      }
    }

    return { workspaceId, meta, docs, flocks };
  });
}

function createEmptyHydratedWorkspace(runtime: CrdtRuntime, workspaceId: string): HydratedWorkspace {
  return {
    workspaceId,
    meta: new runtime.Flock(),
    docs: new Map(),
    flocks: new Map(),
  };
}

function ensureLoroRepoSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS "writer_owner" (id INTEGER PRIMARY KEY CHECK(id = 1), token TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS "maintenance" (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS "docs" (
      doc_id TEXT PRIMARY KEY,
      snapshot BLOB NOT NULL,
      updated_at INTEGER NOT NULL,
      snapshot_digest TEXT
    );
    CREATE TABLE IF NOT EXISTS "doc_updates" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL,
      update_data BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS "idx_doc_updates_doc_id" ON "doc_updates"(doc_id, id);
    CREATE TABLE IF NOT EXISTS "flock_docs" (
      flock_doc_id TEXT PRIMARY KEY,
      snapshot BLOB NOT NULL,
      updated_at INTEGER NOT NULL,
      snapshot_digest TEXT
    );
    CREATE TABLE IF NOT EXISTS "flock_doc_updates" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flock_doc_id TEXT NOT NULL,
      update_data BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS "idx_flock_doc_updates_doc_id" ON "flock_doc_updates"(flock_doc_id, id);
    CREATE TABLE IF NOT EXISTS "meta_snapshot" (
      id INTEGER PRIMARY KEY,
      snapshot BLOB NOT NULL,
      updated_at INTEGER NOT NULL,
      snapshot_digest TEXT
    );
    CREATE TABLE IF NOT EXISTS "meta_updates" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      update_data BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS "doc_cursor_urls" (
      doc_id TEXT NOT NULL,
      stream_url TEXT NOT NULL,
      PRIMARY KEY (doc_id, stream_url)
    );
    CREATE TABLE IF NOT EXISTS "remote_cursors" (
      stream_url TEXT PRIMARY KEY,
      next_offset TEXT NOT NULL,
      server_lower_bound_version TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS "replica_checkpoints" (
      resource_key TEXT PRIMARY KEY,
      generation TEXT NOT NULL,
      cursors TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
  `);
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function sha256File(filePath: string): string {
  return sha256Hex(fs.readFileSync(filePath));
}

function collectMigratableFiles(
  dataDir: string,
  workspaceId: string
): Map<string, { absPath: string; size: number; mtimeMs: number }> {
  const result = new Map<string, { absPath: string; size: number; mtimeMs: number }>();
  const walk = (rootDir: string, relPrefix: string) => {
    if (!fs.existsSync(rootDir)) return;
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.DS_Store')) continue;
      const abs = path.join(rootDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        const st = fs.statSync(abs);
        result.set(rel, { absPath: abs, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };

  walk(path.join(dataDir, 'chats'), 'chats');
  if (workspaceId) {
    walk(path.join(dataDir, 'plugins', workspaceId), 'plugins/__workspace__');
  }
  const ryugiHosts = path.join(dataDir, 'ryugi', 'hosts.json');
  if (fs.existsSync(ryugiHosts) && fs.statSync(ryugiHosts).isFile()) {
    const st = fs.statSync(ryugiHosts);
    result.set('ryugi/hosts.json', { absPath: ryugiHosts, size: st.size, mtimeMs: st.mtimeMs });
  }

  return result;
}

function resolveMigratedFileAbsPath(dataDir: string, workspaceId: string, relKey: string): string {
  if (relKey.startsWith('plugins/__workspace__/')) {
    const sub = relKey.slice('plugins/__workspace__/'.length);
    return path.join(dataDir, 'plugins', workspaceId, ...sub.split('/'));
  }
  return path.join(dataDir, ...relKey.split('/'));
}

function formatTimestamp(ms: number | string | undefined): string {
  if (typeof ms === 'string' && ms.trim()) {
    const parsed = Date.parse(ms);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString().replace('T', ' ').slice(0, 16);
    return ms.slice(0, 24);
  }
  if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
  }
  return '-';
}

function summarizeValue(val: unknown): string {
  if (val === null || val === undefined) return '(empty)';
  if (typeof val === 'string') return val.length > 80 ? `${val.slice(0, 80)}…` : val;
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const title =
      (typeof obj.title === 'string' && obj.title) ||
      (typeof obj.name === 'string' && obj.name) ||
      (typeof obj.label === 'string' && obj.label) ||
      (typeof obj.command === 'string' && obj.command);
    const raw = JSON.stringify(val);
    if (title) {
      return `${title} (${raw.length} B)`;
    }
    return raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
  }
  return String(val);
}

function extractDocLabel(
  docId: string,
  meta: FlockLike,
  docBytes?: Uint8Array,
  runtime?: CrdtRuntime
): string {
  const titleFromMeta = meta.get(['m', docId, 'title']) ?? meta.get(['m', docId, 'name']);
  if (typeof titleFromMeta === 'string' && titleFromMeta.trim()) {
    return titleFromMeta.trim();
  }
  if (docId.startsWith('today-')) {
    return docId.slice('today-'.length);
  }
  if (docBytes && runtime) {
    const doc = new runtime.LoroDoc();
    try {
      doc.import(docBytes);
      const defTitle = doc.getMap('definition').get('title');
      if (typeof defTitle === 'string' && defTitle.trim()) return defTitle.trim();
    } catch {
      // Ignore
    } finally {
      doc.free();
    }
  }
  return docId;
}

function describeCatalogKey(key: readonly unknown[], value: unknown): string {
  const kind = typeof key[0] === 'string' ? key[0] : 'entry';
  const obj = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  const friendly =
    (obj && typeof obj.name === 'string' && obj.name.trim()) ||
    (obj && typeof obj.title === 'string' && obj.title.trim()) ||
    (obj && typeof obj.slug === 'string' && obj.slug.trim()) ||
    (typeof key[1] === 'string' ? key[1] : '');
  return friendly ? `${kind}: ${friendly}` : JSON.stringify(key);
}

function resolveDefaultElectronUserDataDir(
  kind: 'lody-oss' | 'lody-cloud',
  homeDir: string,
  platform: NodeJS.Platform = process.platform
): string {
  const appName = kind === 'lody-oss' ? 'Lody OSS' : 'Lody';
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', appName);
  }
  if (platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), appName);
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), appName);
}

/**
 * Inspects a single Lody or LodyNest `lody-data` directory and returns workspace
 * counts, daemon status, and file statistics without mutating anything.
 */
export function inspectDataDirectory(input: {
  id: string;
  kind: 'lody' | 'lodynest';
  label: string;
  dataDir: string;
  electronUserDataDir?: string;
}): DataInstallationInfo {
  const dataDir = path.resolve(input.dataDir);
  const exists = fs.existsSync(dataDir);
  const daemon = exists ? checkDataDirDaemonStatus(dataDir) : { running: false, pid: null };
  if (!exists) {
    return {
      ...input,
      dataDir,
      exists: false,
      daemonRunning: false,
      daemonPid: null,
      workspaces: [],
      fileCount: 0,
    };
  }

  const runtime = resolveCrdtRuntime();
  const catalog = readWorkspaceCatalog(dataDir);
  const workspaces: DataInstallationWorkspaceSummary[] = [];
  let totalFiles = 0;

  for (const ws of catalog.workspaces) {
    const sqlitePath = path.join(dataDir, 'loro-repo', ws.workspaceId, 'repo.sqlite3');
    const repoExists = fs.existsSync(sqlitePath);
    let conversations = 0;
    let dailyNotes = 0;
    let schedules = 0;
    let tasks = 0;
    let catalogEntries = 0;

    if (repoExists) {
      try {
        const hydrated = hydrateWorkspaceFromSqlite(runtime, sqlitePath, ws.workspaceId);
        for (const docId of hydrated.docs.keys()) {
          if (hydrated.meta.get(['e', docId]) === false) continue;
          const cat = classifyDocCategory(docId);
          if (cat === 'conversations') conversations += 1;
          else if (cat === 'dailyNotes') dailyNotes += 1;
          else if (cat === 'schedules') schedules += 1;
          else if (cat === 'tasks') tasks += 1;
        }
        const wfFlock = hydrated.flocks.get(`${ws.workspaceId}:wf:workspace`);
        if (wfFlock) {
          catalogEntries = wfFlock.flock.scan().filter((e) => e.key[0] !== 'importReceipt').length;
        }
      } catch {
        // Leave zero counts if repo is unreadable
      }
    }

    totalFiles = Math.max(totalFiles, collectMigratableFiles(dataDir, ws.workspaceId).size);
    workspaces.push({
      workspaceId: ws.workspaceId,
      name: ws.name,
      slug: ws.slug,
      conversations,
      dailyNotes,
      schedules,
      tasks,
      catalogEntries,
      repoExists,
    });
  }

  if (workspaces.length === 0) {
    totalFiles = collectMigratableFiles(dataDir, '').size;
  }

  return {
    ...input,
    dataDir,
    exists: true,
    daemonRunning: daemon.running,
    daemonPid: daemon.pid,
    workspaces,
    fileCount: totalFiles,
  };
}

/**
 * Discovers all standard Lody (Official OSS & Cloud) and LodyNest (Local & Cloud profiles)
 * data installations on this machine so users can freely inspect and convert between them.
 */
export function discoverDataInstallations(options?: {
  osHomeDir?: string;
  lodyNestHomeDir?: string;
  platform?: NodeJS.Platform;
}): DataInstallationInfo[] {
  const osHome = options?.osHomeDir ? path.resolve(options.osHomeDir) : os.homedir();
  const lodyNestHome = resolveLodyNestHome(options?.lodyNestHomeDir);
  const localPaths = resolveLocalModePaths(lodyNestHome);
  const store = readProfilesStore(lodyNestHome);
  const platform = options?.platform ?? process.platform;

  const list: DataInstallationInfo[] = [
    inspectDataDirectory({
      id: 'lodynest-local',
      kind: 'lodynest',
      label: 'LodyNest (Local)',
      dataDir: localPaths.dataDir,
      electronUserDataDir: localPaths.electronUserDataDir,
    }),
    inspectDataDirectory({
      id: 'lody-oss',
      kind: 'lody',
      label: 'Lody OSS (Local)',
      dataDir: path.join(osHome, '.lody-oss'),
      electronUserDataDir: resolveDefaultElectronUserDataDir('lody-oss', osHome, platform),
    }),
    inspectDataDirectory({
      id: 'lody-cloud',
      kind: 'lody',
      label: 'Lody (Cloud Cache)',
      dataDir: path.join(osHome, '.lody'),
      electronUserDataDir: resolveDefaultElectronUserDataDir('lody-cloud', osHome, platform),
    }),
  ];

  for (const profile of store.profiles) {
    list.push(
      inspectDataDirectory({
        id: `lodynest-profile:${profile.id}`,
        kind: 'lodynest',
        label: `LodyNest · ${profile.name}`,
        dataDir: profile.dataDir,
        electronUserDataDir: path.join(path.dirname(profile.dataDir), 'electron-user-data'),
      })
    );
  }

  return list;
}

/**
 * Resolves a shorthand installation ID (`lody-oss`, `lody-cloud`, `lodynest-local`,
 * `lodynest-profile:<id>`) or a filesystem directory path to an absolute `lody-data` path.
 */
export function resolveInstallationDataDir(
  selector: string,
  options?: { osHomeDir?: string; lodyNestHomeDir?: string }
): string {
  const trimmed = selector.trim();
  const osHome = options?.osHomeDir ? path.resolve(options.osHomeDir) : os.homedir();
  const lodyNestHome = resolveLodyNestHome(options?.lodyNestHomeDir);
  if (trimmed === 'lody-oss') return path.join(osHome, '.lody-oss');
  if (trimmed === 'lody-cloud' || trimmed === 'lody') return path.join(osHome, '.lody');
  if (trimmed === 'lodynest-local' || trimmed === 'lodynest') {
    return resolveLocalModePaths(lodyNestHome).dataDir;
  }
  if (trimmed.startsWith('lodynest-profile:')) {
    const profileId = trimmed.slice('lodynest-profile:'.length);
    const store = readProfilesStore(lodyNestHome);
    const found = store.profiles.find((p) => p.id === profileId || p.name === profileId);
    if (!found) throw new Error(`LodyNest server profile not found: ${profileId}`);
    return found.dataDir;
  }
  return path.resolve(trimmed);
}

const ALL_CATEGORIES: MigrationCategory[] = [
  'conversations',
  'dailyNotes',
  'catalog',
  'schedules',
  'tasks',
  'comments',
  'files',
];

function samePath(a: string, b: string): boolean {
  const normA = fs.existsSync(a) ? fs.realpathSync(a) : path.resolve(a);
  const normB = fs.existsSync(b) ? fs.realpathSync(b) : path.resolve(b);
  return normA === normB;
}

function pickWorkspace(
  dataDir: string,
  requestedId?: string
): { workspaceId: string; name: string; slug: string; repoPath: string; exists: boolean } | null {
  const catalog = readWorkspaceCatalog(dataDir);
  if (requestedId) {
    const match = catalog.workspaces.find(
      (ws) =>
        ws.workspaceId === requestedId || ws.slug === requestedId || ws.name === requestedId
    );
    if (match) {
      const repoPath = path.join(dataDir, 'loro-repo', match.workspaceId, 'repo.sqlite3');
      return { ...match, repoPath, exists: fs.existsSync(repoPath) };
    }
    const directRepo = path.join(dataDir, 'loro-repo', requestedId, 'repo.sqlite3');
    if (fs.existsSync(directRepo)) {
      return {
        workspaceId: requestedId,
        name: requestedId,
        slug: 'local',
        repoPath: directRepo,
        exists: true,
      };
    }
    return null;
  }
  const first = catalog.workspaces[0];
  if (!first) return null;
  const repoPath = path.join(dataDir, 'loro-repo', first.workspaceId, 'repo.sqlite3');
  return { ...first, repoPath, exists: fs.existsSync(repoPath) };
}

interface InternalPlan {
  plan: DataMigrationPlan;
  runtime: CrdtRuntime;
  sourceWs: HydratedWorkspace;
  targetWs: HydratedWorkspace;
  sourceFiles: Map<string, { absPath: string; size: number; mtimeMs: number }>;
  targetFiles: Map<string, { absPath: string; size: number; mtimeMs: number }>;
  docActions: Array<{
    docId: string;
    category: MigrationCategory;
    kind: 'add' | 'merge' | 'unchanged' | 'conflict';
    conflictId?: string;
    reason?: ConflictReason;
  }>;
  flockActions: Array<{
    sourceFlockId: string;
    targetFlockId: string;
    suffix: 'wf:workspace' | 'sr' | 'ti';
    category: MigrationCategory;
    entries: Array<{
      encodedKey: string;
      key: unknown[];
      sourceRecord: unknown;
      sourceValue: unknown;
      kind: 'add' | 'unchanged' | 'conflict';
      conflictId?: string;
    }>;
  }>;
  fileActions: Array<{
    relPath: string;
    kind: 'add' | 'unchanged' | 'conflict';
    conflictId?: string;
  }>;
}

function buildInternalMigrationPlan(input: {
  sourceDir: string;
  targetDir: string;
  sourceWorkspaceId?: string;
  targetWorkspaceId?: string;
  includeFiles?: boolean;
}): InternalPlan {
  const sourceDir = path.resolve(input.sourceDir);
  const targetDir = path.resolve(input.targetDir);
  const includeFiles = input.includeFiles !== false;

  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Source data directory does not exist: ${sourceDir}`);
  }
  if (samePath(sourceDir, targetDir)) {
    throw new Error('Source and target data directories must be different.');
  }

  const runtime = resolveCrdtRuntime();
  const srcPick = pickWorkspace(sourceDir, input.sourceWorkspaceId);
  if (!srcPick || !srcPick.exists) {
    throw new Error(
      `No readable Lody/LodyNest workspace database found in source directory: ${sourceDir}`
    );
  }

  const tgtPick = fs.existsSync(targetDir)
    ? pickWorkspace(targetDir, input.targetWorkspaceId)
    : null;
  const targetWillInitialize = !tgtPick || !tgtPick.exists;
  const targetWorkspaceId =
    tgtPick?.workspaceId ??
    input.targetWorkspaceId ??
    `lw_${crypto.randomBytes(16).toString('hex')}`;
  const targetWorkspaceName = tgtPick?.name ?? srcPick.name;

  const sourceWs = hydrateWorkspaceFromSqlite(runtime, srcPick.repoPath, srcPick.workspaceId);
  const targetWs =
    tgtPick && tgtPick.exists
      ? hydrateWorkspaceFromSqlite(runtime, tgtPick.repoPath, tgtPick.workspaceId)
      : createEmptyHydratedWorkspace(runtime, targetWorkspaceId);

  const countMap = new Map<MigrationCategory, DataMigrationCategoryCounts>();
  for (const category of ALL_CATEGORIES) {
    countMap.set(category, { category, add: 0, merge: 0, unchanged: 0, conflicts: 0 });
  }
  const conflicts: DataMigrationConflict[] = [];
  const docActions: InternalPlan['docActions'] = [];
  const flockActions: InternalPlan['flockActions'] = [];
  const fileActions: InternalPlan['fileActions'] = [];

  // 1. Compare all LoroDoc rooms (sessions, daily notes, schedules, tasks, comments)
  for (const [docId, srcEntry] of sourceWs.docs.entries()) {
    const category = classifyDocCategory(docId);
    if (!category) continue;
    // Skip items explicitly deleted in source
    if (sourceWs.meta.get(['e', docId]) === false) continue;

    const bucket = countMap.get(category)!;
    const tgtDeleted = targetWs.meta.get(['e', docId]) === false;
    const tgtEntry = targetWs.docs.get(docId);
    const label = extractDocLabel(docId, sourceWs.meta, srcEntry.bytes, runtime);
    const srcUpdated =
      (sourceWs.meta.get(['m', docId, 'updatedAt']) as string | number | undefined) ??
      srcEntry.updatedAt;
    const tgtUpdated =
      (targetWs.meta.get(['m', docId, 'updatedAt']) as string | number | undefined) ??
      tgtEntry?.updatedAt;

    if (tgtDeleted) {
      const conflictId = `doc:${docId}`;
      bucket.conflicts += 1;
      conflicts.push({
        id: conflictId,
        category,
        label,
        reason: 'deleted-in-target',
        sourceSummary: `Updated ${formatTimestamp(srcUpdated)} (${srcEntry.bytes.length} B)`,
        targetSummary: 'Deleted in target workspace',
        allowedResolutions: ['keep-target', 'keep-source'],
        defaultResolution: 'keep-target',
        docId,
      });
      docActions.push({ docId, category, kind: 'conflict', conflictId, reason: 'deleted-in-target' });
      continue;
    }

    if (!tgtEntry) {
      bucket.add += 1;
      docActions.push({ docId, category, kind: 'add' });
      continue;
    }

    const srcDoc = new runtime.LoroDoc();
    const tgtDoc = new runtime.LoroDoc();
    try {
      srcDoc.import(srcEntry.bytes);
      tgtDoc.import(tgtEntry.bytes);
      const srcVer = getVersionMap(srcDoc);
      const tgtVer = getVersionMap(tgtDoc);

      if (tgtVer.size === 0) {
        bucket.add += 1;
        docActions.push({ docId, category, kind: 'add' });
      } else if (versionCovers(tgtVer, srcVer)) {
        bucket.unchanged += 1;
        docActions.push({ docId, category, kind: 'unchanged' });
      } else if (!hasSharedPeer(srcVer, tgtVer)) {
        // Same ID with zero shared history (e.g. two independent daily notes for the same date
        // or colliding IDs) -> flag explicit conflict!
        const conflictId = `doc:${docId}`;
        bucket.conflicts += 1;
        const canKeepBoth = category === 'conversations' || category === 'tasks' || category === 'schedules';
        const canMerge = category === 'dailyNotes';
        const allowed: ConflictResolution[] = [
          ...(canMerge ? (['merge'] as const) : []),
          ...(canKeepBoth ? (['keep-both'] as const) : []),
          'keep-target',
          'keep-source',
        ];
        conflicts.push({
          id: conflictId,
          category,
          label,
          reason: 'unrelated-same-id',
          sourceSummary: `Updated ${formatTimestamp(srcUpdated)} (${srcEntry.bytes.length} B)`,
          targetSummary: `Updated ${formatTimestamp(tgtUpdated)} (${tgtEntry.bytes.length} B)`,
          allowedResolutions: allowed,
          defaultResolution: canMerge ? 'merge' : canKeepBoth ? 'keep-both' : 'keep-target',
          docId,
        });
        docActions.push({
          docId,
          category,
          kind: 'conflict',
          conflictId,
          reason: 'unrelated-same-id',
        });
      } else if (versionCovers(srcVer, tgtVer)) {
        // Source is a strict fast-forward superset of Target -> lossless CRDT merge, no conflict!
        bucket.merge += 1;
        docActions.push({ docId, category, kind: 'merge' });
      } else {
        // Divergent edits on both sides (shared peer, neither covers the other) -> flag conflict with CRDT merge default!
        const conflictId = `doc:${docId}`;
        bucket.conflicts += 1;
        const canKeepBoth = category === 'conversations';
        conflicts.push({
          id: conflictId,
          category,
          label,
          reason: 'divergent-history',
          sourceSummary: `Updated ${formatTimestamp(srcUpdated)} (${srcEntry.bytes.length} B)`,
          targetSummary: `Updated ${formatTimestamp(tgtUpdated)} (${tgtEntry.bytes.length} B)`,
          allowedResolutions: canKeepBoth
            ? ['merge', 'keep-source', 'keep-target', 'keep-both']
            : ['merge', 'keep-source', 'keep-target'],
          defaultResolution: 'merge',
          docId,
        });
        docActions.push({
          docId,
          category,
          kind: 'conflict',
          conflictId,
          reason: 'divergent-history',
        });
      }
    } finally {
      srcDoc.free();
      tgtDoc.free();
    }
  }

  // 2. Compare Flock catalog rooms (`wf:workspace`, `sr`, `ti`) entry-by-entry
  for (const [srcFlockId, srcFlockEntry] of sourceWs.flocks.entries()) {
    const classified = classifyFlockSuffix(srcFlockId, sourceWs.workspaceId);
    if (!classified) continue;

    const targetFlockId = `${targetWorkspaceId}:${classified.suffix}`;
    const tgtFlock = targetWs.flocks.get(targetFlockId)?.flock ?? new runtime.Flock();
    const srcJson = srcFlockEntry.flock.exportJson();
    const srcValues = new Map<string, { key: unknown[]; value: unknown }>();
    for (const row of srcFlockEntry.flock.scan()) {
      srcValues.set(JSON.stringify(row.key), row);
    }

    const bucket = countMap.get(classified.category)!;
    const entryPlans: InternalPlan['flockActions'][number]['entries'] = [];

    for (const [encodedKey, srcRecord] of Object.entries(srcJson.entries)) {
      const key = JSON.parse(encodedKey) as unknown[];
      if (key[0] === 'importReceipt') continue;
      // In schedule registry, withhold per-machine run rows across workspaces
      if (
        classified.suffix === 'sr' &&
        sourceWs.workspaceId !== targetWorkspaceId &&
        key[0] !== 'schedule' &&
        key[0] !== 'tombstone'
      ) {
        continue;
      }

      const liveRow = srcValues.get(encodedKey);
      if (!liveRow) {
        // Tombstone-only record in source: skip when target doesn't have the key, otherwise unchanged
        continue;
      }
      const tgtValue = tgtFlock.get(key);
      if (tgtValue === undefined) {
        bucket.add += 1;
        entryPlans.push({
          encodedKey,
          key,
          sourceRecord: srcRecord,
          sourceValue: liveRow.value,
          kind: 'add',
        });
      } else if (JSON.stringify(tgtValue) === JSON.stringify(liveRow.value)) {
        bucket.unchanged += 1;
        entryPlans.push({
          encodedKey,
          key,
          sourceRecord: srcRecord,
          sourceValue: liveRow.value,
          kind: 'unchanged',
        });
      } else {
        const conflictId = `flock:${classified.suffix}:${sha256Hex(Buffer.from(encodedKey)).slice(0, 12)}`;
        bucket.conflicts += 1;
        conflicts.push({
          id: conflictId,
          category: classified.category,
          label: describeCatalogKey(key, liveRow.value),
          reason: 'catalog-value-conflict',
          sourceSummary: summarizeValue(liveRow.value),
          targetSummary: summarizeValue(tgtValue),
          allowedResolutions: ['merge', 'keep-source', 'keep-target'],
          defaultResolution: 'merge',
          flockDocId: targetFlockId,
          encodedKey,
        });
        entryPlans.push({
          encodedKey,
          key,
          sourceRecord: srcRecord,
          sourceValue: liveRow.value,
          kind: 'conflict',
          conflictId,
        });
      }
    }

    if (entryPlans.length > 0) {
      flockActions.push({
        sourceFlockId: srcFlockId,
        targetFlockId,
        suffix: classified.suffix,
        category: classified.category,
        entries: entryPlans,
      });
    }
  }

  // 3. Compare supplementary local files (`chats/`, `plugins/<wsId>/`, `ryugi/hosts.json`)
  const sourceFiles = includeFiles
    ? collectMigratableFiles(sourceDir, sourceWs.workspaceId)
    : new Map<string, { absPath: string; size: number; mtimeMs: number }>();
  const targetFiles = includeFiles
    ? collectMigratableFiles(targetDir, targetWorkspaceId)
    : new Map<string, { absPath: string; size: number; mtimeMs: number }>();

  if (includeFiles) {
    const bucket = countMap.get('files')!;
    for (const [relPath, srcMeta] of sourceFiles.entries()) {
      const tgtMeta = targetFiles.get(relPath);
      if (!tgtMeta) {
        bucket.add += 1;
        fileActions.push({ relPath, kind: 'add' });
        continue;
      }
      if (srcMeta.size === tgtMeta.size && sha256File(srcMeta.absPath) === sha256File(tgtMeta.absPath)) {
        bucket.unchanged += 1;
        fileActions.push({ relPath, kind: 'unchanged' });
        continue;
      }
      const conflictId = `file:${relPath}`;
      bucket.conflicts += 1;
      conflicts.push({
        id: conflictId,
        category: 'files',
        label: relPath.replace('plugins/__workspace__/', 'plugins/'),
        reason: 'file-content-conflict',
        sourceSummary: `${srcMeta.size} B · ${formatTimestamp(srcMeta.mtimeMs)}`,
        targetSummary: `${tgtMeta.size} B · ${formatTimestamp(tgtMeta.mtimeMs)}`,
        allowedResolutions: ['keep-both', 'keep-target', 'keep-source'],
        defaultResolution: 'keep-both',
        relativePath: relPath,
      });
      fileActions.push({ relPath, kind: 'conflict', conflictId });
    }
  }

  const counts = ALL_CATEGORIES.map((c) => countMap.get(c)!);
  const totals = counts.reduce(
    (acc, c) => ({
      add: acc.add + c.add,
      merge: acc.merge + c.merge,
      unchanged: acc.unchanged + c.unchanged,
      conflicts: acc.conflicts + c.conflicts,
    }),
    { add: 0, merge: 0, unchanged: 0, conflicts: 0 }
  );

  const sourceDaemon = checkDataDirDaemonStatus(sourceDir);
  const targetDaemon = fs.existsSync(targetDir)
    ? checkDataDirDaemonStatus(targetDir)
    : { running: false, pid: null };
  const warnings: string[] = [];
  if (targetDaemon.running) {
    warnings.push(
      `Target directory daemon is currently running (PID ${targetDaemon.pid}). Close the target app before writing.`
    );
  }
  if (targetWillInitialize) {
    warnings.push(
      'Target data directory has no workspace yet; executing migration will initialize a fresh compatible workspace.'
    );
  }

  const planId = sha256Hex(
    Buffer.from(
      JSON.stringify({
        sourceDir,
        targetDir,
        sourceWorkspaceId: srcPick.workspaceId,
        targetWorkspaceId,
        totals,
        conflictIds: conflicts.map((c) => c.id),
      })
    )
  ).slice(0, 16);

  return {
    plan: {
      planId,
      sourceDir,
      targetDir,
      sourceWorkspaceId: srcPick.workspaceId,
      targetWorkspaceId,
      sourceWorkspaceName: srcPick.name,
      targetWorkspaceName,
      targetWillInitialize,
      sourceDaemonRunning: sourceDaemon.running,
      targetDaemonRunning: targetDaemon.running,
      includeFiles,
      counts,
      totals,
      conflicts,
      warnings,
    },
    runtime,
    sourceWs,
    targetWs,
    sourceFiles,
    targetFiles,
    docActions,
    flockActions,
    fileActions,
  };
}

/**
 * Pure read-only dry-run planner that compares Source vs Target Lody/LodyNest data
 * directories and returns itemized changes plus every detected conflict.
 */
export function planDataMigration(input: {
  sourceDir: string;
  targetDir: string;
  sourceWorkspaceId?: string;
  targetWorkspaceId?: string;
  includeFiles?: boolean;
}): DataMigrationPlan {
  return buildInternalMigrationPlan(input).plan;
}

function initializeTargetMetadataIfNeeded(input: {
  targetDir: string;
  targetWorkspaceId: string;
  targetWorkspaceName: string;
}): void {
  fs.mkdirSync(path.join(input.targetDir, 'loro-repo', input.targetWorkspaceId), {
    recursive: true,
    mode: 0o700,
  });

  const identityPath = path.join(input.targetDir, 'local-identity.json');
  let userId: string;
  if (fs.existsSync(identityPath)) {
    const parsed = JSON.parse(fs.readFileSync(identityPath, 'utf8')) as { userId?: string };
    userId = parsed.userId || `local:${crypto.randomBytes(16).toString('hex')}`;
  } else {
    userId = `local:${crypto.randomBytes(16).toString('hex')}`;
    fs.writeFileSync(
      identityPath,
      `${JSON.stringify({ userId, createdAt: new Date().toISOString() }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 }
    );
  }

  const machineIdPath = path.join(input.targetDir, 'machine-id');
  let machineId: string;
  if (fs.existsSync(machineIdPath)) {
    machineId = fs.readFileSync(machineIdPath, 'utf8').trim() || crypto.randomUUID();
  } else {
    machineId = crypto.randomUUID();
    fs.writeFileSync(machineIdPath, `${machineId}\n`, { encoding: 'utf8', mode: 0o600 });
  }

  const catalogPath = path.join(input.targetDir, 'workspace-catalog.json');
  if (!fs.existsSync(catalogPath)) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const machineName = os.hostname();
    const catalog = {
      version: 1,
      identity: { userId },
      machine: { machineId, machineName },
      workspaces: [
        {
          workspaceId: input.targetWorkspaceId,
          name: input.targetWorkspaceName || 'Lody',
          slug: 'local',
          role: 'owner',
          state: 'active',
          cachedAt: nowMs,
          machine: { machineId, machineName, cachedAt: nowMs },
          accessSnapshot: { ownerUserId: userId, verifiedAt: nowIso },
        },
      ],
      sessions: [],
    };
    fs.writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  }
}

function createTargetPreWriteBackup(targetDir: string, targetWorkspaceId: string): string | null {
  const repoPath = path.join(targetDir, 'loro-repo', targetWorkspaceId, 'repo.sqlite3');
  const catalogPath = path.join(targetDir, 'workspace-catalog.json');
  if (!fs.existsSync(repoPath) && !fs.existsSync(catalogPath)) {
    return null;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(targetDir, '.lodynest-migration-backups', stamp);
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(catalogPath)) {
    fs.copyFileSync(catalogPath, path.join(backupDir, 'workspace-catalog.json'));
  }
  if (fs.existsSync(repoPath)) {
    fs.copyFileSync(repoPath, path.join(backupDir, 'repo.sqlite3'));
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${repoPath}${suffix}`)) {
        fs.copyFileSync(`${repoPath}${suffix}`, path.join(backupDir, `repo.sqlite3${suffix}`));
      }
    }
  }
  return backupDir;
}

function resolveConflictChoice(
  conflict: DataMigrationConflict,
  resolutions: Record<string, ConflictResolution> | undefined,
  globalDefault: ConflictResolution | undefined
): ConflictResolution {
  const explicit = resolutions?.[conflict.id];
  if (explicit && conflict.allowedResolutions.includes(explicit)) {
    return explicit;
  }
  if (globalDefault && conflict.allowedResolutions.includes(globalDefault)) {
    return globalDefault;
  }
  return conflict.defaultResolution;
}

function copyDocMetaEntries(input: {
  sourceMeta: FlockLike;
  targetMeta: FlockLike;
  sourceDocId: string;
  targetDocId: string;
  overwriteExisting: boolean;
  titleSuffix?: string;
}): void {
  const { sourceMeta, targetMeta, sourceDocId, targetDocId, overwriteExisting, titleSuffix } = input;
  const srcJson = sourceMeta.exportJson();

  if (sourceDocId === targetDocId && !overwriteExisting && !titleSuffix) {
    // Clock-preserving CRDT merge of Meta entries for this docId
    const subset: Record<string, unknown> = {};
    for (const [encodedKey, record] of Object.entries(srcJson.entries)) {
      const key = JSON.parse(encodedKey) as unknown[];
      if ((key[0] === 'e' || key[0] === 'm') && key[1] === sourceDocId) {
        subset[encodedKey] = record;
      }
    }
    if (Object.keys(subset).length > 0) {
      targetMeta.importJson({ version: srcJson.version, entries: subset });
    }
    targetMeta.put(['e', targetDocId], true);
    return;
  }

  // Overwrite or cloned-ID copy: write fresh values onto targetMeta so target gets updated cleanly
  targetMeta.put(['e', targetDocId], true);
  for (const row of sourceMeta.scan()) {
    if (row.key[0] === 'm' && row.key[1] === sourceDocId && typeof row.key[2] === 'string') {
      const field = row.key[2];
      let val = row.value;
      if (field === 'id' && sourceDocId !== targetDocId) {
        val = targetDocId.replace(/^(session-|task-|schedule-)/, '');
      } else if (field === 'title' && titleSuffix && typeof val === 'string') {
        val = `${val}${titleSuffix}`;
      }
      targetMeta.put(['m', targetDocId, field], val);
    }
  }
}

function makeSuffixedFilePath(absPath: string): string {
  const dir = path.dirname(absPath);
  const ext = path.extname(absPath);
  const base = path.basename(absPath, ext);
  let candidate = path.join(dir, `${base}.migrated${ext}`);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base}.migrated-${n}${ext}`);
    n += 1;
  }
  return candidate;
}

/**
 * Executes a bidirectional Lody <-> LodyNest data merge atomically with pre-write
 * backup, lossless Loro/Flock CRDT merging, and explicit conflict resolution.
 */
export function applyDataMigration(input: DataMigrationApplyInput): DataMigrationResult {
  const internal = buildInternalMigrationPlan(input);
  const { plan, runtime, sourceWs, targetWs } = internal;

  if (plan.targetDaemonRunning && !input.allowLiveTarget) {
    throw new Error(
      `Target directory daemon is currently running (${plan.targetDir}). Close the target application before writing.`
    );
  }

  const conflictMap = new Map(plan.conflicts.map((c) => [c.id, c]));
  const backupDir = createTargetPreWriteBackup(plan.targetDir, plan.targetWorkspaceId);
  initializeTargetMetadataIfNeeded({
    targetDir: plan.targetDir,
    targetWorkspaceId: plan.targetWorkspaceId,
    targetWorkspaceName: plan.targetWorkspaceName,
  });

  const applied = {
    added: 0,
    merged: 0,
    overwritten: 0,
    keptBoth: 0,
    skipped: 0,
    filesCopied: 0,
  };
  let conflictsResolved = 0;

  const docsToWrite = new Map<string, { bytes: Uint8Array; updatedAt: number }>();
  const flocksToWrite = new Map<string, { flock: FlockLike; updatedAt: number }>();
  const nowMs = Date.now();

  // 1. Apply LoroDoc room actions & conflict resolutions
  for (const action of internal.docActions) {
    const srcEntry = sourceWs.docs.get(action.docId)!;
    const tgtEntry = targetWs.docs.get(action.docId);

    if (action.kind === 'unchanged') {
      continue;
    }
    if (action.kind === 'add') {
      docsToWrite.set(action.docId, { bytes: srcEntry.bytes, updatedAt: nowMs });
      copyDocMetaEntries({
        sourceMeta: sourceWs.meta,
        targetMeta: targetWs.meta,
        sourceDocId: action.docId,
        targetDocId: action.docId,
        overwriteExisting: false,
      });
      applied.added += 1;
      continue;
    }
    if (action.kind === 'merge') {
      const mergedDoc = new runtime.LoroDoc();
      try {
        if (tgtEntry) mergedDoc.import(tgtEntry.bytes);
        mergedDoc.import(srcEntry.bytes);
        docsToWrite.set(action.docId, {
          bytes: mergedDoc.export({ mode: 'snapshot' }),
          updatedAt: nowMs,
        });
      } finally {
        mergedDoc.free();
      }
      copyDocMetaEntries({
        sourceMeta: sourceWs.meta,
        targetMeta: targetWs.meta,
        sourceDocId: action.docId,
        targetDocId: action.docId,
        overwriteExisting: false,
      });
      applied.merged += 1;
      continue;
    }

    // Conflict resolution
    const conflict = conflictMap.get(action.conflictId!)!;
    const choice = resolveConflictChoice(
      conflict,
      input.resolutions,
      input.defaultConflictResolution
    );
    conflictsResolved += 1;

    if (choice === 'keep-target') {
      applied.skipped += 1;
      continue;
    }

    if (choice === 'keep-source') {
      docsToWrite.set(action.docId, { bytes: srcEntry.bytes, updatedAt: nowMs });
      copyDocMetaEntries({
        sourceMeta: sourceWs.meta,
        targetMeta: targetWs.meta,
        sourceDocId: action.docId,
        targetDocId: action.docId,
        overwriteExisting: true,
      });
      applied.overwritten += 1;
      continue;
    }

    if (choice === 'merge') {
      const mergedDoc = new runtime.LoroDoc();
      try {
        if (tgtEntry) mergedDoc.import(tgtEntry.bytes);
        mergedDoc.import(srcEntry.bytes);
        docsToWrite.set(action.docId, {
          bytes: mergedDoc.export({ mode: 'snapshot' }),
          updatedAt: nowMs,
        });
      } finally {
        mergedDoc.free();
      }
      copyDocMetaEntries({
        sourceMeta: sourceWs.meta,
        targetMeta: targetWs.meta,
        sourceDocId: action.docId,
        targetDocId: action.docId,
        overwriteExisting: false,
      });
      applied.merged += 1;
      continue;
    }

    if (choice === 'keep-both') {
      const prefixMatch = /^(session-|task-|schedule-)/.exec(action.docId);
      const prefix = prefixMatch ? prefixMatch[1] : 'session-';
      const newDocId = `${prefix}${crypto.randomUUID()}`;
      docsToWrite.set(newDocId, { bytes: srcEntry.bytes, updatedAt: nowMs });
      copyDocMetaEntries({
        sourceMeta: sourceWs.meta,
        targetMeta: targetWs.meta,
        sourceDocId: action.docId,
        targetDocId: newDocId,
        overwriteExisting: true,
        titleSuffix: ' (Migrated)',
      });
      applied.keptBoth += 1;
    }
  }

  // 2. Apply Flock catalog actions & conflict resolutions
  for (const fa of internal.flockActions) {
    const srcFlockEntry = sourceWs.flocks.get(fa.sourceFlockId)!;
    const srcJson = srcFlockEntry.flock.exportJson();
    const existingTarget = targetWs.flocks.get(fa.targetFlockId)?.flock ?? new runtime.Flock();
    const mergeSubset: Record<string, unknown> = {};
    let modified = false;

    for (const entry of fa.entries) {
      if (entry.kind === 'unchanged') continue;
      if (entry.kind === 'add') {
        mergeSubset[entry.encodedKey] = entry.sourceRecord;
        modified = true;
        applied.added += 1;
        continue;
      }

      const conflict = conflictMap.get(entry.conflictId!)!;
      const choice = resolveConflictChoice(
        conflict,
        input.resolutions,
        input.defaultConflictResolution
      );
      conflictsResolved += 1;

      if (choice === 'keep-target') {
        applied.skipped += 1;
      } else if (choice === 'merge') {
        mergeSubset[entry.encodedKey] = entry.sourceRecord;
        modified = true;
        applied.merged += 1;
      } else if (choice === 'keep-source') {
        existingTarget.put(entry.key, entry.sourceValue);
        modified = true;
        applied.overwritten += 1;
      }
    }

    if (Object.keys(mergeSubset).length > 0) {
      existingTarget.importJson({ version: srcJson.version, entries: mergeSubset });
    }
    if (modified) {
      flocksToWrite.set(fa.targetFlockId, { flock: existingTarget, updatedAt: nowMs });
      targetWs.meta.put(['ef', fa.targetFlockId], true);
    }
  }

  // 3. Persist merged LoroDocs, Flocks, and Meta atomically into target repo.sqlite3
  const targetRepoPath = path.join(
    plan.targetDir,
    'loro-repo',
    plan.targetWorkspaceId,
    'repo.sqlite3'
  );
  const db = new DatabaseSync(targetRepoPath);
  try {
    ensureLoroRepoSchema(db);
    db.exec('BEGIN IMMEDIATE;');
    try {
      const upsertDoc = db.prepare(
        `INSERT INTO "docs"(doc_id, snapshot, updated_at, snapshot_digest)
         VALUES(?, ?, ?, ?)
         ON CONFLICT(doc_id) DO UPDATE SET
           snapshot = excluded.snapshot,
           updated_at = excluded.updated_at,
           snapshot_digest = excluded.snapshot_digest`
      );
      const delDocUpdates = db.prepare('DELETE FROM "doc_updates" WHERE doc_id = ?');

      for (const [docId, entry] of docsToWrite.entries()) {
        upsertDoc.run(docId, entry.bytes, entry.updatedAt, sha256Hex(entry.bytes));
        delDocUpdates.run(docId);
      }

      const upsertFlock = db.prepare(
        `INSERT INTO "flock_docs"(flock_doc_id, snapshot, updated_at, snapshot_digest)
         VALUES(?, ?, ?, ?)
         ON CONFLICT(flock_doc_id) DO UPDATE SET
           snapshot = excluded.snapshot,
           updated_at = excluded.updated_at,
           snapshot_digest = excluded.snapshot_digest`
      );
      const delFlockUpdates = db.prepare(
        'DELETE FROM "flock_doc_updates" WHERE flock_doc_id = ?'
      );
      const delCheckpoint = db.prepare(
        'DELETE FROM "replica_checkpoints" WHERE resource_key = ?'
      );

      for (const [flockId, entry] of flocksToWrite.entries()) {
        const bytes = entry.flock.exportFile();
        upsertFlock.run(flockId, bytes, entry.updatedAt, sha256Hex(bytes));
        delFlockUpdates.run(flockId);
        delCheckpoint.run(`flock:${flockId}`);
      }

      if (docsToWrite.size > 0 || flocksToWrite.size > 0) {
        const metaBytes = targetWs.meta.exportFile();
        db.prepare('DELETE FROM "meta_snapshot"').run();
        db.prepare(
          'INSERT INTO "meta_snapshot"(id, snapshot, updated_at, snapshot_digest) VALUES(1, ?, ?, ?)'
        ).run(metaBytes, nowMs, sha256Hex(metaBytes));
        db.prepare('DELETE FROM "meta_updates"').run();
        delCheckpoint.run('meta');
      }

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Ignore checkpoint errors
    }
  } finally {
    db.close();
  }

  // 4. Copy / resolve supplementary local files (`chats/`, `plugins/`, `ryugi/hosts.json`)
  for (const fa of internal.fileActions) {
    if (fa.kind === 'unchanged') continue;
    const srcMeta = internal.sourceFiles.get(fa.relPath)!;
    const targetAbs = resolveMigratedFileAbsPath(
      plan.targetDir,
      plan.targetWorkspaceId,
      fa.relPath
    );

    if (fa.kind === 'add') {
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true, mode: 0o700 });
      fs.copyFileSync(srcMeta.absPath, targetAbs);
      applied.filesCopied += 1;
      applied.added += 1;
      continue;
    }

    const conflict = conflictMap.get(fa.conflictId!)!;
    const choice = resolveConflictChoice(
      conflict,
      input.resolutions,
      input.defaultConflictResolution
    );
    conflictsResolved += 1;

    if (choice === 'keep-target') {
      applied.skipped += 1;
    } else if (choice === 'keep-source') {
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true, mode: 0o700 });
      fs.copyFileSync(srcMeta.absPath, targetAbs);
      applied.filesCopied += 1;
      applied.overwritten += 1;
    } else if (choice === 'keep-both') {
      const altAbs = makeSuffixedFilePath(targetAbs);
      fs.mkdirSync(path.dirname(altAbs), { recursive: true, mode: 0o700 });
      fs.copyFileSync(srcMeta.absPath, altAbs);
      applied.filesCopied += 1;
      applied.keptBoth += 1;
    }
  }

  return {
    ok: true,
    sourceDir: plan.sourceDir,
    targetDir: plan.targetDir,
    sourceWorkspaceId: plan.sourceWorkspaceId,
    targetWorkspaceId: plan.targetWorkspaceId,
    backupDir,
    applied,
    conflictsResolved,
    finishedAt: new Date().toISOString(),
  };
}
