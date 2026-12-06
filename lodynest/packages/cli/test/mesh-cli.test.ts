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

    // 7. Mesh connection address settings default to LAN-only and update via `mesh address`
    const defaultAddr = await runCliCaptureJson<{
      connectionAddresses: { allowLan: boolean; allowTailscale: boolean; allowPublic: boolean };
      resolvedEndpoints: Array<{ kind: string; origin: string }>;
    }>(['mesh', 'address', '--data-dir', dataDir, '--json']);
    assert.equal(defaultAddr.connectionAddresses.allowLan, true);
    assert.equal(defaultAddr.connectionAddresses.allowTailscale, false);
    assert.equal(defaultAddr.connectionAddresses.allowPublic, false);
    assert.ok(defaultAddr.resolvedEndpoints.every((e) => e.kind === 'lan'));

    const updatedAddr = await runCliCaptureJson<{
      connectionAddresses: {
        allowLan: boolean;
        allowTailscale: boolean;
        tailscaleAddress?: string;
        allowPublic: boolean;
        publicAddress?: string;
      };
      resolvedEndpoints: Array<{ kind: string; origin: string }>;
    }>([
      'mesh',
      'address',
      '--tailscale',
      '100.64.2.15',
      '--public',
      'mesh.example.com:9443',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(updatedAddr.connectionAddresses.allowTailscale, true);
    assert.equal(updatedAddr.connectionAddresses.tailscaleAddress, '100.64.2.15');
    assert.equal(updatedAddr.connectionAddresses.allowPublic, true);
    assert.equal(updatedAddr.connectionAddresses.publicAddress, 'mesh.example.com:9443');
    assert.ok(updatedAddr.resolvedEndpoints.some((e) => e.kind === 'tailscale'));
    assert.ok(
      updatedAddr.resolvedEndpoints.some(
        (e) => e.kind === 'public' && e.origin === 'https://mesh.example.com:9443'
      )
    );

    // Reject private IP in --public
    await assert.rejects(
      () => runCli(['mesh', 'address', '--public', '192.168.1.10', '--data-dir', dataDir]),
      /Invalid Public address/
    );

    // Reset back to LAN-only
    const resetAddr = await runCliCaptureJson<{
      connectionAddresses: { allowLan: boolean; allowTailscale: boolean; allowPublic: boolean };
    }>(['mesh', 'address', '--no-tailscale', '--no-public', '--data-dir', dataDir, '--json']);
    assert.equal(resetAddr.connectionAddresses.allowLan, true);
    assert.equal(resetAddr.connectionAddresses.allowTailscale, false);
    assert.equal(resetAddr.connectionAddresses.allowPublic, false);

    // 8. LodyNest Web CLI lifecycle (`mesh web status/enable/passkey/sessions/disable/auth reset`)
    const webDefault = await runCliCaptureJson<{ enabled: boolean; authMode: string }>([
      'mesh',
      'web',
      'status',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(webDefault.enabled, false);
    assert.equal(webDefault.authMode, 'password');

    const webEnabled = await runCliCaptureJson<{
      web: { enabled: boolean; authMode: string; hasPassword: boolean; urls: string[] };
    }>([
      'mesh',
      'web',
      'enable',
      '--password',
      'CliWebPass2026!',
      '--rp-id',
      'cli-host.local',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(webEnabled.web.enabled, true);
    assert.equal(webEnabled.web.hasPassword, true);
    assert.ok(webEnabled.web.urls.some((u) => u.includes('cli-host.local')));

    const enrollLink = await runCliCaptureJson<{ enrollUrl: string; rpId: string | null }>([
      'mesh',
      'web',
      'passkey',
      'enroll-link',
      '--label',
      'My Phone',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.ok(enrollLink.enrollUrl.includes('#enroll='));
    assert.equal(enrollLink.rpId, 'cli-host.local');

    const pkList = await runCliCaptureJson<{ passkeys: unknown[]; rpId: string | null }>([
      'mesh',
      'web',
      'passkey',
      'list',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(pkList.passkeys.length, 0);
    assert.equal(pkList.rpId, 'cli-host.local');

    const revokedSess = await runCliCaptureJson<{ revokedCount: number }>([
      'mesh',
      'web',
      'revoke-sessions',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(revokedSess.revokedCount, 0);

    const webDisabled = await runCliCaptureJson<{ enabled: boolean }>([
      'mesh',
      'web',
      'disable',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(webDisabled.enabled, false);

    const webReset = await runCliCaptureJson<{ enabled: boolean; hasPassword: boolean; authMode: string }>([
      'mesh',
      'web',
      'auth',
      'reset',
      '--data-dir',
      dataDir,
      '--json',
    ]);
    assert.equal(webReset.enabled, false);
    assert.equal(webReset.hasPassword, false);
    assert.equal(webReset.authMode, 'password');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
