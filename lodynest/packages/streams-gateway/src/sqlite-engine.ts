import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface StreamRecordEntry {
  startOffset: number;
  endOffset: number;
  contentType: string;
  body: Buffer;
}

export interface StreamMetaRow {
  id: number;
  bucketId: string;
  streamId: string;
  contentType: string;
  nextOffset: number;
  closed: boolean;
}

export interface RecordBoundaryResult {
  offset: string;
  boundary: boolean;
  notAfterHead: boolean;
  head: string;
}

export function encodeStreamOffset(offset: number): string {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError(`Invalid stream offset: ${offset}`);
  }
  return String(offset).padStart(20, '0');
}

export function decodeStreamOffset(raw: string): number {
  if (raw === '-1' || raw === '') return 0;
  if (!/^\d{1,20}$/.test(raw)) {
    throw new Error(`Invalid stream offset string: ${raw}`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`Out-of-range stream offset: ${raw}`);
  }
  return n;
}

export interface AppendResult {
  startOffset: number;
  nextOffset: number;
  contentType: string;
}

export class StreamConflictError extends Error {
  readonly currentHead: number;
  constructor(expected: number, actual: number) {
    super(`Stream offset conflict: expected ${expected}, actual ${actual}`);
    this.name = 'StreamConflictError';
    this.currentHead = actual;
  }
}

export class StreamNotFoundError extends Error {
  constructor(bucketId: string, streamId: string) {
    super(`Stream not found: ${bucketId}/${streamId}`);
    this.name = 'StreamNotFoundError';
  }
}

export interface EphemeralEntry {
  seq: number;
  payload: Buffer;
  contentType: string;
  updatedAt: number;
}

const EPHEMERAL_ENTRY_TTL_MS = 5 * 60 * 1000;
const EPHEMERAL_MAX_ENTRIES_PER_CHANNEL = 256;
const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function readPostcardVarUint(bytes: Uint8Array, offset: number): { value: number; next: number } | null {
  let value = 0;
  for (let i = 0; i < 5; i += 1) {
    const idx = offset + i;
    if (idx >= bytes.byteLength) return null;
    const byte = bytes[idx]!;
    value += (byte & 0x7f) * 2 ** (7 * i);
    if ((byte & 0x80) === 0) {
      return { value, next: idx + 1 };
    }
  }
  return null;
}

/**
 * Extracts the key of a single-entry Loro `EphemeralStore` update
 * (`varint(1)`, `varint(keyLen)`, UTF-8 key bytes) so concurrent devices in the
 * same workspace preserve independent presence slots instead of overwriting
 * each other before a new client bootstraps.
 */
export function extractLoroEphemeralKey(payload: Uint8Array): string | null {
  const count = readPostcardVarUint(payload, 0);
  if (!count || count.value !== 1) return null;
  const keyLen = readPostcardVarUint(payload, count.next);
  if (!keyLen) return null;
  const end = keyLen.next + keyLen.value;
  if (end > payload.byteLength) return null;
  try {
    return utf8FatalDecoder.decode(payload.subarray(keyLen.next, end));
  } catch {
    return null;
  }
}

interface EphemeralChannelBucket {
  nextSeq: number;
  entries: Map<string, EphemeralEntry>;
}

/**
 * Protocol-compatible Durable Streams + Snapshots + Record-Boundary + Ephemeral
 * Presence engine backed by Node's native `node:sqlite` (WAL mode).
 *
 * Uses the exact 20-digit numeric byte-offset format and `/record-boundary`
 * semantics of patched `@loro-dev/sqlite-riverrun@0.3.0`, while remaining zero-dep.
 */
export class SqliteDurableStreamsEngine {
  private readonly db: DatabaseSync;
  private readonly emitter = new EventEmitter();
  private readonly ephemeralState = new Map<string, EphemeralChannelBucket>();
  private closed = false;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    this.emitter.setMaxListeners(0);
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS streams (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bucket_id TEXT NOT NULL,
        stream_id TEXT NOT NULL,
        content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        next_offset INTEGER NOT NULL DEFAULT 0,
        closed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE(bucket_id, stream_id)
      );
      CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stream_id_fk INTEGER NOT NULL REFERENCES streams(id) ON DELETE CASCADE,
        start_offset INTEGER NOT NULL,
        end_offset INTEGER NOT NULL,
        content_type TEXT NOT NULL,
        body BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_entries_stream_offset
        ON entries(stream_id_fk, start_offset);
      CREATE TABLE IF NOT EXISTS snapshots (
        stream_id_fk INTEGER NOT NULL REFERENCES streams(id) ON DELETE CASCADE,
        snapshot_offset INTEGER NOT NULL,
        content_type TEXT NOT NULL,
        body BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(stream_id_fk, snapshot_offset)
      );
    `);
  }

  private streamKey(bucketId: string, streamId: string): string {
    return `${bucketId}\0${streamId}`;
  }

  private ephemeralKey(bucketId: string, streamId: string, channel: string): string {
    return `eph:${bucketId}\0${streamId}\0${channel}`;
  }

  getStream(bucketId: string, streamId: string): StreamMetaRow | null {
    const row = this.db
      .prepare(
        'SELECT id, bucket_id, stream_id, content_type, next_offset, closed FROM streams WHERE bucket_id = ? AND stream_id = ?'
      )
      .get(bucketId, streamId) as
      | {
          id: number;
          bucket_id: string;
          stream_id: string;
          content_type: string;
          next_offset: number;
          closed: number;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      bucketId: row.bucket_id,
      streamId: row.stream_id,
      contentType: row.content_type,
      nextOffset: row.next_offset,
      closed: row.closed !== 0,
    };
  }

  createStream(
    bucketId: string,
    streamId: string,
    contentType = 'application/octet-stream'
  ): { created: boolean; stream: StreamMetaRow } {
    const existing = this.getStream(bucketId, streamId);
    if (existing) {
      return { created: false, stream: existing };
    }
    this.db
      .prepare(
        'INSERT INTO streams (bucket_id, stream_id, content_type, next_offset, closed, created_at) VALUES (?, ?, ?, 0, 0, ?)'
      )
      .run(bucketId, streamId, contentType, Date.now());
    const stream = this.getStream(bucketId, streamId)!;
    return { created: true, stream };
  }

  deleteStream(bucketId: string, streamId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM streams WHERE bucket_id = ? AND stream_id = ?')
      .run(bucketId, streamId);
    return Number(res.changes) > 0;
  }

  append(
    bucketId: string,
    streamId: string,
    body: Buffer,
    options?: {
      contentType?: string;
      expectedOffset?: number;
      autoCreate?: boolean;
    }
  ): AppendResult {
    const contentType = options?.contentType || 'application/octet-stream';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let stream = this.getStream(bucketId, streamId);
      if (!stream) {
        if (options?.autoCreate) {
          this.db
            .prepare(
              'INSERT INTO streams (bucket_id, stream_id, content_type, next_offset, closed, created_at) VALUES (?, ?, ?, 0, 0, ?)'
            )
            .run(bucketId, streamId, contentType, Date.now());
          stream = this.getStream(bucketId, streamId)!;
        } else {
          throw new StreamNotFoundError(bucketId, streamId);
        }
      }

      if (options?.expectedOffset !== undefined && stream.nextOffset !== options.expectedOffset) {
        throw new StreamConflictError(options.expectedOffset, stream.nextOffset);
      }

      const startOffset = stream.nextOffset;
      const endOffset = startOffset + body.length;

      if (body.length > 0) {
        this.db
          .prepare(
            'INSERT INTO entries (stream_id_fk, start_offset, end_offset, content_type, body) VALUES (?, ?, ?, ?, ?)'
          )
          .run(stream.id, startOffset, endOffset, contentType, body);
        this.db
          .prepare('UPDATE streams SET next_offset = ? WHERE id = ?')
          .run(endOffset, stream.id);
      }
      this.db.exec('COMMIT');

      const result: AppendResult = {
        startOffset,
        nextOffset: endOffset,
        contentType: stream.contentType,
      };
      if (body.length > 0) {
        this.emitter.emit(this.streamKey(bucketId, streamId), result);
      }
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  readFromOffset(
    bucketId: string,
    streamId: string,
    offset: number
  ): {
    stream: StreamMetaRow;
    entries: StreamRecordEntry[];
    nextOffset: number;
    upToDate: boolean;
  } {
    const stream = this.getStream(bucketId, streamId);
    if (!stream) {
      throw new StreamNotFoundError(bucketId, streamId);
    }
    const rows = this.db
      .prepare(
        'SELECT start_offset, end_offset, content_type, body FROM entries WHERE stream_id_fk = ? AND start_offset >= ? ORDER BY start_offset ASC'
      )
      .all(stream.id, offset) as Array<{
      start_offset: number;
      end_offset: number;
      content_type: string;
      body: Uint8Array;
    }>;

    const entries: StreamRecordEntry[] = rows.map((row) => ({
      startOffset: row.start_offset,
      endOffset: row.end_offset,
      contentType: row.content_type,
      body: Buffer.from(row.body),
    }));

    return {
      stream,
      entries,
      nextOffset: stream.nextOffset,
      upToDate: true,
    };
  }

  isRecordBoundary(streamIdFk: number, offset: number): boolean {
    if (offset === 0) return true;
    const row = this.db
      .prepare('SELECT 1 AS hit FROM entries WHERE stream_id_fk = ? AND end_offset = ? LIMIT 1')
      .get(streamIdFk, offset);
    return row !== undefined;
  }

  /**
   * Implements patched `@loro-dev/sqlite-riverrun` `record-boundary` contract
   * required by Lody E2EE `admitStreamsSnapshot`.
   */
  recordBoundary(bucketId: string, streamId: string, offset: number): RecordBoundaryResult {
    const stream = this.getStream(bucketId, streamId);
    if (!stream) {
      throw new StreamNotFoundError(bucketId, streamId);
    }
    return {
      offset: encodeStreamOffset(offset),
      boundary: this.isRecordBoundary(stream.id, offset),
      notAfterHead: offset <= stream.nextOffset,
      head: encodeStreamOffset(stream.nextOffset),
    };
  }

  putSnapshot(
    bucketId: string,
    streamId: string,
    snapshotOffset: number,
    body: Buffer,
    contentType = 'application/octet-stream'
  ): { snapshotOffset: number } {
    const stream = this.getStream(bucketId, streamId);
    if (!stream) {
      throw new StreamNotFoundError(bucketId, streamId);
    }
    if (snapshotOffset > stream.nextOffset || !this.isRecordBoundary(stream.id, snapshotOffset)) {
      throw new Error(
        `Snapshot offset ${encodeStreamOffset(snapshotOffset)} is not a valid record boundary <= head ${encodeStreamOffset(stream.nextOffset)}`
      );
    }
    this.db
      .prepare(
        'INSERT OR REPLACE INTO snapshots (stream_id_fk, snapshot_offset, content_type, body, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(stream.id, snapshotOffset, contentType, body, Date.now());
    return { snapshotOffset };
  }

  getLatestSnapshotOffset(bucketId: string, streamId: string): number | null {
    const stream = this.getStream(bucketId, streamId);
    if (!stream) return null;
    const row = this.db
      .prepare('SELECT MAX(snapshot_offset) AS max_off FROM snapshots WHERE stream_id_fk = ?')
      .get(stream.id) as { max_off: number | null } | undefined;
    return row && typeof row.max_off === 'number' ? row.max_off : null;
  }

  getSnapshot(
    bucketId: string,
    streamId: string,
    snapshotOffset: number
  ): { snapshotOffset: number; contentType: string; body: Buffer } | null {
    const stream = this.getStream(bucketId, streamId);
    if (!stream) return null;
    const row = this.db
      .prepare(
        'SELECT snapshot_offset, content_type, body FROM snapshots WHERE stream_id_fk = ? AND snapshot_offset = ?'
      )
      .get(stream.id, snapshotOffset) as
      | { snapshot_offset: number; content_type: string; body: Uint8Array }
      | undefined;
    if (!row) return null;
    return {
      snapshotOffset: row.snapshot_offset,
      contentType: row.content_type,
      body: Buffer.from(row.body),
    };
  }

  waitForUpdate(
    bucketId: string,
    streamId: string,
    afterOffset: number,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<boolean> {
    const current = this.getStream(bucketId, streamId);
    if (!current || current.nextOffset > afterOffset) {
      return Promise.resolve(true);
    }
    if (signal?.aborted) {
      return Promise.resolve(false);
    }
    const key = this.streamKey(bucketId, streamId);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (updated: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.emitter.off(key, onAppend);
        signal?.removeEventListener('abort', onAbort);
        resolve(updated);
      };
      const onAppend = () => done(true);
      const onAbort = () => done(false);
      const timer = setTimeout(() => done(false), timeoutMs);
      this.emitter.on(key, onAppend);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  subscribe(
    bucketId: string,
    streamId: string,
    listener: (append: AppendResult) => void
  ): () => void {
    const key = this.streamKey(bucketId, streamId);
    this.emitter.on(key, listener);
    return () => this.emitter.off(key, listener);
  }

  // --- Ephemeral presence side-channel (process-local, volatile) ---

  private pruneExpiredEphemeral(bucket: EphemeralChannelBucket, now: number): void {
    for (const [slotKey, entry] of bucket.entries) {
      if (now - entry.updatedAt > EPHEMERAL_ENTRY_TTL_MS) {
        bucket.entries.delete(slotKey);
      }
    }
    while (bucket.entries.size > EPHEMERAL_MAX_ENTRIES_PER_CHANNEL) {
      let oldestKey: string | null = null;
      let oldestSeq = Infinity;
      for (const [slotKey, entry] of bucket.entries) {
        if (entry.seq < oldestSeq) {
          oldestSeq = entry.seq;
          oldestKey = slotKey;
        }
      }
      if (oldestKey === null) break;
      bucket.entries.delete(oldestKey);
    }
  }

  publishEphemeral(
    bucketId: string,
    streamId: string,
    channel: string,
    payload: Buffer,
    contentType = 'application/octet-stream'
  ): EphemeralEntry {
    const key = this.ephemeralKey(bucketId, streamId, channel);
    let bucket = this.ephemeralState.get(key);
    if (!bucket) {
      bucket = { nextSeq: 0, entries: new Map() };
      this.ephemeralState.set(key, bucket);
    }
    const now = Date.now();
    this.pruneExpiredEphemeral(bucket, now);
    const seq = ++bucket.nextSeq;
    const next: EphemeralEntry = {
      seq,
      payload: Buffer.from(payload),
      contentType,
      updatedAt: now,
    };
    const slotKey = extractLoroEphemeralKey(next.payload) ?? '__default__';
    bucket.entries.set(slotKey, next);
    this.emitter.emit(key, next);
    return next;
  }

  readAllEphemeral(bucketId: string, streamId: string, channel: string): EphemeralEntry[] {
    const bucket = this.ephemeralState.get(this.ephemeralKey(bucketId, streamId, channel));
    if (!bucket) return [];
    this.pruneExpiredEphemeral(bucket, Date.now());
    return [...bucket.entries.values()].sort((a, b) => a.seq - b.seq);
  }

  readEphemeral(bucketId: string, streamId: string, channel: string): EphemeralEntry | null {
    const entries = this.readAllEphemeral(bucketId, streamId, channel);
    return entries.length > 0 ? entries[entries.length - 1]! : null;
  }

  subscribeEphemeral(
    bucketId: string,
    streamId: string,
    channel: string,
    listener: (entry: EphemeralEntry) => void
  ): () => void {
    const key = this.ephemeralKey(bucketId, streamId, channel);
    this.emitter.on(key, listener);
    return () => this.emitter.off(key, listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emitter.removeAllListeners();
    this.db.close();
  }
}
