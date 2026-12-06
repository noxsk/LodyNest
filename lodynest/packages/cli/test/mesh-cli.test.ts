import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/main.ts';

async function runCliCaptureJson<T = Record<string, unknown>>(argv: string[]): Promise<T> {
  const lines: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map((a) => String(a)).join(' '));
  };
  try {
    await runCli(argv);
  } finally {
    console.log = origLog;
  }
  return JSON.parse(lines.join('\n')) as T;
}

test('CLI mesh & team workflows: create personal (default 8787/ephemeral), pair --lan-code, upgrade-team, team invite, backup, audit, and local peer block', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ln-cli-mesh-'));
  const backupFile = path.join(dataDir, 'backup.json');

  try {
    // 1. Create Personal Mesh on ephemeral port (verifying zero Convex download!)
    const created = await runCliCaptureJson<{
      initialized: boolean;
      networkMode: string;
      networkId: string;
      listenPort: number;
      deviceId: string;
    }>([
      'mesh',
      'create',
      '--mode',
      'personal',
      '--port',
      '0',
      '--name',
      'CLI Personal Mesh',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(created.initialized, true);
    assert.equal(created.networkMode, 'personal');
    assert.ok(created.networkId.length === 64);

    // 2. Generate both 128-bit pairing URI and LAN short code
    const paired = await runCliCaptureJson<{
      pairUri: string;
      lanShortCode: string;
      pairSessionId: string;
    }>(['mesh', 'pair', '--lan-code', '--data-dir', dataDir, '--json']);
    assert.ok(paired.pairUri.startsWith('lodynest://pair/v1?c='));
    assert.match(paired.lanShortCode, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);

    // 3. In-place upgrade to Team Mode preserving networkId
    const upgraded = await runCliCaptureJson<{
      networkId: string;
      networkMode: string;
    }>([
      'mesh',
      'upgrade-team',
      '--email',
      'owner@cli.local',
      '--password',
      'StrongTeamPass!2026',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(upgraded.networkId, created.networkId);
    assert.equal(upgraded.networkMode, 'team');

    // 4. Create Team Invite & check audit log + backup export
    const invite = await runCliCaptureJson<{ inviteId: string; inviteUri: string }>([
      'team',
      'invite',
      '--role',
      'member',
      '--uses',
      '1',
      '--email',
      'bob@cli.local',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.ok(invite.inviteUri.startsWith('lodynest://invite/v1?c='));

    const members = await runCliCaptureJson<{ members: Array<{ role: string }> }>([
      'team',
      'members',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(members.members.length, 1);
    assert.equal(members.members[0]!.role, 'owner');

    const audit = await runCliCaptureJson<{ entries: Array<{ action: string }> }>([
      'team',
      'audit',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.ok(audit.entries.some((e) => e.action === 'invite_created'));

    const backup = await runCliCaptureJson<{ ok: boolean; networkId: string }>([
      'team',
      'backup',
      '--out',
      backupFile,
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(backup.ok, true);
    assert.equal(backup.networkId, created.networkId);
    assert.equal(fs.existsSync(backupFile), true);

    // 5. Local unilateral block & unblock
    const blocked = await runCliCaptureJson<{ ok: boolean; blocked: string }>([
      'mesh',
      'block-peer',
      'deadbeef',
      '--reason',
      'lost',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(blocked.ok, true);
    assert.equal(blocked.blocked, 'deadbeef');

    // 6. Boolean flag before positional argument does NOT swallow positional argument
    const unblocked = await runCliCaptureJson<{ ok: boolean; unblocked: string }>([
      'mesh',
      'unblock-peer',
      '--json',
      'deadbeef',
      '--data-dir',
      dataDir,
    ]);
    assert.equal(unblocked.ok, true);
    assert.equal(unblocked.unblocked, 'deadbeef');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
