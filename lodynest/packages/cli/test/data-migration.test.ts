import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  applyDataMigration,
  discoverDataInstallations,
  planDataMigration,
} from '../src/data-migration.ts';

function loadCrdtTestModule<T>(pkgName: string): T {
  const envDir = process.env.LODYNEST_CRDT_NODE_MODULES?.trim();
  const anchors = [
    ...(envDir ? [path.join(envDir, 'package.json'), path.join(envDir, '_anchor.cjs')] : []),
    path.resolve(import.meta.dirname, '../../../../apps/cli/package.json'),
  ];
  let lastError: unknown;
  for (const anchor of anchors) {
    try {
      return createRequire(anchor)(pkgName) as T;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

const { LoroDoc } = loadCrdtTestModule<{
  LoroDoc: new () => {
    setPeerId(id: bigint | string | number): void;
    getText(name: string): { insert(idx: number, s: string): void; toString(): string };
    getMap(name: string): { set(k: string, v: unknown): void; get(k: string): unknown };
    import(bytes: Uint8Array): void;
    export(opts: { mode: 'snapshot' }): Uint8Array;
    toJSON(): Record<string, unknown>;
    free(): void;
  };
}>('loro-crdt');
const { Flock } = loadCrdtTestModule<{
  Flock: {
    new (): {
      put(key: readonly unknown[], value: unknown): void;
      delete(key: readonly unknown[]): void;
      get(key: readonly unknown[]): unknown;
      scan(): Array<{ key: unknown[]; value: unknown }>;
      exportFile(): Uint8Array;
      importFile(bytes: Uint8Array): void;
    };
    fromFile(bytes: Uint8Array): {
      get(key: readonly unknown[]): unknown;
      scan(): Array<{ key: unknown[]; value: unknown }>;
    };
  };
}>('@loro-dev/flock-wasm');

function createTestLodyDataDir(input: {
  dir: string;
  workspaceId: string;
  workspaceName: string;
  docs: Array<{ docId: string; title?: string; bytes: Uint8Array; deleted?: boolean }>;
  catalogEntries?: Array<{ key: unknown[]; value: unknown }>;
  files?: Record<string, string>;
}): void {
  const repoDir = path.join(input.dir, 'loro-repo', input.workspaceId);
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(
    path.join(input.dir, 'local-identity.json'),
    JSON.stringify({ userId: 'local:testuser', createdAt: new Date().toISOString() })
  );
  fs.writeFileSync(path.join(input.dir, 'machine-id'), 'machine-test-1\n');
  fs.writeFileSync(
    path.join(input.dir, 'workspace-catalog.json'),
    JSON.stringify({
      version: 1,
      identity: { userId: 'local:testuser' },
      machine: { machineId: 'machine-test-1', machineName: 'test-mac' },
      workspaces: [
        {
          workspaceId: input.workspaceId,
          name: input.workspaceName,
          slug: 'local',
          role: 'owner',
          state: 'active',
        },
      ],
      sessions: [],
    })
  );

  const db = new DatabaseSync(path.join(repoDir, 'repo.sqlite3'));
  db.exec(`
    CREATE TABLE docs (doc_id TEXT PRIMARY KEY, snapshot BLOB NOT NULL, updated_at INTEGER NOT NULL, snapshot_digest TEXT);
    CREATE TABLE doc_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, update_data BLOB NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE flock_docs (flock_doc_id TEXT PRIMARY KEY, snapshot BLOB NOT NULL, updated_at INTEGER NOT NULL, snapshot_digest TEXT);
    CREATE TABLE flock_doc_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, flock_doc_id TEXT NOT NULL, update_data BLOB NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE meta_snapshot (id INTEGER PRIMARY KEY, snapshot BLOB NOT NULL, updated_at INTEGER NOT NULL, snapshot_digest TEXT);
    CREATE TABLE meta_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, update_data BLOB NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE replica_checkpoints (resource_key TEXT PRIMARY KEY, generation TEXT NOT NULL, cursors TEXT NOT NULL, updated_at_ms INTEGER NOT NULL);
  `);

  const meta = new Flock();
  const now = Date.now();
  for (const d of input.docs) {
    meta.put(['e', d.docId], d.deleted ? false : true);
    if (d.title) meta.put(['m', d.docId, 'title'], d.title);
    meta.put(['m', d.docId, 'updatedAt'], new Date(now).toISOString());
    db.prepare('INSERT INTO docs(doc_id, snapshot, updated_at, snapshot_digest) VALUES(?,?,?,?)').run(
      d.docId,
      d.bytes,
      now,
      null
    );
  }

  if (input.catalogEntries && input.catalogEntries.length > 0) {
    const flockId = `${input.workspaceId}:wf:workspace`;
    const wf = new Flock();
    for (const entry of input.catalogEntries) {
      wf.put(entry.key, entry.value);
    }
    meta.put(['ef', flockId], true);
    db.prepare(
      'INSERT INTO flock_docs(flock_doc_id, snapshot, updated_at, snapshot_digest) VALUES(?,?,?,?)'
    ).run(flockId, wf.exportFile(), now, null);
  }

  db.prepare('INSERT INTO meta_snapshot(id, snapshot, updated_at, snapshot_digest) VALUES(1,?,?,?)').run(
    meta.exportFile(),
    now,
    null
  );
  db.close();

  for (const [rel, content] of Object.entries(input.files ?? {})) {
    const abs = path.join(input.dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

function makeDocBytes(peerId: number, content: string): Uint8Array {
  const d = new LoroDoc();
  d.setPeerId(peerId);
  d.getText('body').insert(0, content);
  const bytes = d.export({ mode: 'snapshot' });
  d.free();
  return bytes;
}

test('discoverDataInstallations verifies Lody and LodyNest data directories are strictly independent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-discover-'));
  try {
    const osHome = path.join(root, 'home');
    const lodyNestHome = path.join(osHome, '.lodynest');
    const lodyOssDir = path.join(osHome, '.lody-oss');
    const lodyNestLocalDir = path.join(lodyNestHome, 'local', 'lody-data');

    createTestLodyDataDir({
      dir: lodyOssDir,
      workspaceId: 'lw_oss_1',
      workspaceName: 'Lody',
      docs: [{ docId: 'session-a', title: 'OSS Chat', bytes: makeDocBytes(1, 'from oss') }],
    });
    createTestLodyDataDir({
      dir: lodyNestLocalDir,
      workspaceId: 'lw_nest_1',
      workspaceName: 'LodyNest',
      docs: [
        { docId: 'session-b', title: 'Nest Chat 1', bytes: makeDocBytes(2, 'from nest 1') },
        { docId: 'session-c', title: 'Nest Chat 2', bytes: makeDocBytes(2, 'from nest 2') },
      ],
    });

    const installs = discoverDataInstallations({ osHomeDir: osHome, lodyNestHomeDir: lodyNestHome });
    const lodyOss = installs.find((i) => i.id === 'lody-oss')!;
    const lodyNest = installs.find((i) => i.id === 'lodynest-local')!;
    const lodyCloud = installs.find((i) => i.id === 'lody-cloud')!;

    assert.notEqual(lodyOss.dataDir, lodyNest.dataDir);
    assert.notEqual(lodyCloud.dataDir, lodyNest.dataDir);
    assert.equal(lodyOss.exists, true);
    assert.equal(lodyOss.workspaces[0]?.conversations, 1);
    assert.equal(lodyNest.exists, true);
    assert.equal(lodyNest.workspaces[0]?.conversations, 2);
    assert.equal(lodyCloud.exists, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('LodyNest -> uninitialized Lody OSS creates a complete compatible workspace without modifying source', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-to-lody-'));
  try {
    const srcDir = path.join(root, 'lodynest-local');
    const tgtDir = path.join(root, 'lody-oss-fresh');

    createTestLodyDataDir({
      dir: srcDir,
      workspaceId: 'lw_nest_src',
      workspaceName: 'LodyNest',
      docs: [
        { docId: 'session-1', title: 'Hello Nest', bytes: makeDocBytes(10, 'hello world') },
        { docId: 'today-2026-12-05', bytes: makeDocBytes(10, 'daily note') },
      ],
      catalogEntries: [
        { key: ['mcp', 'github'], value: { name: 'GitHub', url: 'https://mcp.example' } },
      ],
      files: { 'chats/att.txt': 'attachment-bytes' },
    });

    const plan = planDataMigration({ sourceDir: srcDir, targetDir: tgtDir });
    assert.equal(plan.targetWillInitialize, true);
    assert.equal(plan.totals.conflicts, 0);
    assert.equal(plan.totals.add, 4); // 1 chat + 1 daily note + 1 catalog + 1 file

    const result = applyDataMigration({ sourceDir: srcDir, targetDir: tgtDir });
    assert.equal(result.ok, true);
    assert.equal(result.applied.added, 4);
    assert.equal(result.applied.filesCopied, 1);
    assert.equal(fs.existsSync(path.join(tgtDir, 'workspace-catalog.json')), true);
    assert.equal(fs.readFileSync(path.join(tgtDir, 'chats/att.txt'), 'utf8'), 'attachment-bytes');

    // Re-planning should now report 0 changes / 4 unchanged
    const secondPlan = planDataMigration({ sourceDir: srcDir, targetDir: tgtDir });
    assert.equal(secondPlan.totals.add, 0);
    assert.equal(secondPlan.totals.conflicts, 0);
    assert.equal(secondPlan.totals.unchanged, 4);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('bidirectional merge detects all conflict types, applies per-item resolutions, creates backup, and guards live target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-conflicts-'));
  try {
    const srcDir = path.join(root, 'lody-oss');
    const tgtDir = path.join(root, 'lodynest-local');

    // Shared-ancestor divergent doc (peer 100 base -> peer 101 edit on src, peer 102 edit on tgt)
    const baseDoc = new LoroDoc();
    baseDoc.setPeerId(100);
    baseDoc.getText('body').insert(0, 'Base');
    const baseSnap = baseDoc.export({ mode: 'snapshot' });
    baseDoc.free();

    const srcDiv = new LoroDoc();
    srcDiv.setPeerId(101);
    srcDiv.import(baseSnap);
    srcDiv.getText('body').insert(4, ' +Source');
    const srcDivBytes = srcDiv.export({ mode: 'snapshot' });
    srcDiv.free();

    const tgtDiv = new LoroDoc();
    tgtDiv.setPeerId(102);
    tgtDiv.import(baseSnap);
    tgtDiv.getText('body').insert(4, ' +Target');
    const tgtDivBytes = tgtDiv.export({ mode: 'snapshot' });
    tgtDiv.free();

    createTestLodyDataDir({
      dir: srcDir,
      workspaceId: 'lw_src',
      workspaceName: 'Lody',
      docs: [
        { docId: 'session-new-from-src', title: 'New Chat', bytes: makeDocBytes(201, 'new') },
        { docId: 'session-divergent', title: 'Shared Chat', bytes: srcDivBytes },
        { docId: 'session-collision', title: 'Collision Src', bytes: makeDocBytes(202, 'src unrelated') },
        { docId: 'session-deleted', title: 'Deleted Chat', bytes: makeDocBytes(203, 'resurrect?') },
      ],
      catalogEntries: [
        { key: ['mcp', 'new-mcp'], value: { name: 'NewMCP', cmd: 'npx new' } },
        { key: ['mcp', 'shared-mcp'], value: { name: 'SharedMCP', cmd: 'npx src-v2' } },
      ],
      files: {
        'chats/new.txt': 'brand-new',
        'chats/conflict.txt': 'source-version',
      },
    });

    createTestLodyDataDir({
      dir: tgtDir,
      workspaceId: 'lw_tgt',
      workspaceName: 'LodyNest',
      docs: [
        { docId: 'session-divergent', title: 'Shared Chat', bytes: tgtDivBytes },
        { docId: 'session-collision', title: 'Collision Tgt', bytes: makeDocBytes(302, 'tgt unrelated') },
        { docId: 'session-deleted', title: 'Deleted Chat', bytes: makeDocBytes(303, 'deleted'), deleted: true },
      ],
      catalogEntries: [
        { key: ['mcp', 'shared-mcp'], value: { name: 'SharedMCP', cmd: 'npx tgt-v1' } },
      ],
      files: {
        'chats/conflict.txt': 'target-version',
      },
    });

    const plan = planDataMigration({ sourceDir: srcDir, targetDir: tgtDir });
    assert.equal(plan.totals.add, 3); // session-new-from-src + mcp:new-mcp + chats/new.txt
    assert.equal(plan.totals.conflicts, 5);

    const byReason = new Map(plan.conflicts.map((c) => [c.reason, c]));
    assert.ok(byReason.has('divergent-history'));
    assert.ok(byReason.has('unrelated-same-id'));
    assert.ok(byReason.has('deleted-in-target'));
    assert.ok(byReason.has('catalog-value-conflict'));
    assert.ok(byReason.has('file-content-conflict'));

    // Live daemon guard must refuse writing when target daemon PID is alive
    fs.mkdirSync(path.join(tgtDir, 'run'), { recursive: true });
    fs.writeFileSync(path.join(tgtDir, 'run', 'daemon.json'), JSON.stringify({ pid: process.pid }));
    assert.throws(() => applyDataMigration({ sourceDir: srcDir, targetDir: tgtDir }), /currently running/);
    fs.rmSync(path.join(tgtDir, 'run', 'daemon.json'));

    // Apply with explicit per-conflict choices:
    // - divergent-history -> merge (lossless CRDT merge!)
    // - unrelated-same-id -> keep-both (new UUID copy!)
    // - deleted-in-target -> keep-target (stay deleted!)
    // - catalog-value-conflict -> keep-source (overwrite with src-v2!)
    // - file-content-conflict -> keep-both (creates conflict.migrated.txt!)
    const resolutions = {
      [byReason.get('divergent-history')!.id]: 'merge' as const,
      [byReason.get('unrelated-same-id')!.id]: 'keep-both' as const,
      [byReason.get('deleted-in-target')!.id]: 'keep-target' as const,
      [byReason.get('catalog-value-conflict')!.id]: 'keep-source' as const,
      [byReason.get('file-content-conflict')!.id]: 'keep-both' as const,
    };

    const result = applyDataMigration({ sourceDir: srcDir, targetDir: tgtDir, resolutions });
    assert.equal(result.ok, true);
    assert.equal(result.conflictsResolved, 5);
    assert.ok(result.backupDir && fs.existsSync(path.join(result.backupDir, 'repo.sqlite3')));
    assert.equal(result.applied.added, 3);
    assert.equal(result.applied.merged, 1);
    assert.equal(result.applied.overwritten, 1);
    assert.equal(result.applied.keptBoth, 2);
    assert.equal(result.applied.skipped, 1);

    // Verify merged DB state
    const db = new DatabaseSync(path.join(tgtDir, 'loro-repo', 'lw_tgt', 'repo.sqlite3'));
    try {
      // 1. Divergent doc contains BOTH edits losslessly
      const divRow = db
        .prepare('SELECT snapshot FROM docs WHERE doc_id = ?')
        .get('session-divergent') as { snapshot: Uint8Array };
      const checkDoc = new LoroDoc();
      checkDoc.import(new Uint8Array(divRow.snapshot));
      const mergedText = checkDoc.getText('body').toString();
      checkDoc.free();
      assert.ok(mergedText.includes('Base'));
      assert.ok(mergedText.includes('+Source'));
      assert.ok(mergedText.includes('+Target'));

      // 2. Unrelated same-id kept target intact AND added a cloned session doc
      const allSessionIds = (
        db.prepare("SELECT doc_id FROM docs WHERE doc_id LIKE 'session-%'").all() as Array<{
          doc_id: string;
        }>
      ).map((r) => r.doc_id);
      assert.equal(allSessionIds.length, 5); // divergent + collision + deleted + new-from-src + cloned copy

      // 3. Deleted doc stayed deleted in meta
      const metaRow = db.prepare('SELECT snapshot FROM meta_snapshot LIMIT 1').get() as {
        snapshot: Uint8Array;
      };
      const meta = Flock.fromFile(new Uint8Array(metaRow.snapshot));
      assert.equal(meta.get(['e', 'session-deleted']), false);

      // 4. Catalog conflict overwritten with source value AND new MCP added
      const wfRow = db
        .prepare('SELECT snapshot FROM flock_docs WHERE flock_doc_id = ?')
        .get('lw_tgt:wf:workspace') as { snapshot: Uint8Array };
      const wf = Flock.fromFile(new Uint8Array(wfRow.snapshot));
      assert.deepEqual(wf.get(['mcp', 'shared-mcp']), { name: 'SharedMCP', cmd: 'npx src-v2' });
      assert.deepEqual(wf.get(['mcp', 'new-mcp']), { name: 'NewMCP', cmd: 'npx new' });
    } finally {
      db.close();
    }

    // 5. File conflict kept target untouched AND wrote .migrated copy
    assert.equal(fs.readFileSync(path.join(tgtDir, 'chats/conflict.txt'), 'utf8'), 'target-version');
    assert.equal(
      fs.readFileSync(path.join(tgtDir, 'chats/conflict.migrated.txt'), 'utf8'),
      'source-version'
    );
    assert.equal(fs.readFileSync(path.join(tgtDir, 'chats/new.txt'), 'utf8'), 'brand-new');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
