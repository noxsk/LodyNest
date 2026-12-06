import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyMeshJoinInput,
  formatShortDeviceFingerprint,
  MESH_DEFAULT_PORT,
  type MeshGrantCapabilities,
  type MeshGrantScope,
  type MeshNetworkMode,
} from '../../mesh-core/src/index.ts';
import {
  LodyNestMeshNode,
  resolveDefaultMeshDataDir,
  UpstreamLocalCliIpcAdapter,
} from '../../mesh-daemon/src/index.ts';
import { resolveLocalModePaths } from './profiles.ts';

const BOOLEAN_FLAGS = new Set([
  'json',
  'lan-code',
  'include-future',
  'relay-only',
  'inherit-tool-policy',
  'strict-port',
  'wait',
  'resume',
  'no-mdns',
  'password-stdin',
  'help',
]);

function parseFlags(args: readonly string[]): {
  flags: Record<string, string | boolean>;
  positionals: string[];
} {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        const key = token.slice(2, eq);
        const val = token.slice(eq + 1);
        flags[key] = BOOLEAN_FLAGS.has(key) ? val !== 'false' && val !== '0' : val;
      } else {
        const key = token.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
          continue;
        }
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

function parseIntInRange(raw: string | undefined, defaultVal: number, min: number, max: number, name: string): number {
  if (raw === undefined) return defaultVal;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Invalid ${name} "${raw}": must be an integer between ${min} and ${max}`);
  }
  return n;
}

function resolvePasswordFlag(flags: Record<string, string | boolean>): string | undefined {
  const explicit = getStringFlag(flags, 'password');
  if (explicit !== undefined) return explicit;
  if (flags['password-stdin'] === true) {
    return fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  }
  if (process.env.LODYNEST_PASSWORD) {
    return process.env.LODYNEST_PASSWORD;
  }
  return undefined;
}

/**
 * Runs a control-plane mutation against an ALREADY RUNNING Center if reachable
 * (avoiding EADDRINUSE collisions & port rebinding on `mesh start`), falling back
 * to a short-lived local loopback Center only when the local node owns centerSecret
 * and no Center is currently listening.
 */
async function withReachableCenter<T>(
  node: LodyNestMeshNode,
  listenHost: string,
  fn: () => Promise<T>
): Promise<T> {
  let startedTemp = false;
  try {
    await node.syncControlLogFromCenter();
  } catch {
    if (!node.nodeConfig?.centerSecret) {
      throw new Error(
        'Mesh Center is unreachable. Ensure the Center node is running ("lodynest mesh start") before running this command.'
      );
    }
    await node.start({ listenHost });
    startedTemp = true;
  }
  try {
    return await fn();
  } finally {
    if (startedTemp) {
      await node.stop();
    }
  }
}

function createCliMeshNode(flags: Record<string, string | boolean>): {
  node: LodyNestMeshNode;
  adapter: UpstreamLocalCliIpcAdapter;
} {
  const dataDir = resolveDefaultMeshDataDir(getStringFlag(flags, 'data-dir'));
  const localPaths = resolveLocalModePaths();
  const adapter = new UpstreamLocalCliIpcAdapter({ localDataDir: localPaths.dataDir });
  const node = new LodyNestMeshNode({
    dataDir,
    localHostAdapter: adapter,
    deviceName: getStringFlag(flags, 'device-name') ?? os.hostname(),
  });
  return { node, adapter };
}

function printMeshHelp(): void {
  console.log(`Usage:
  lodynest mesh create [--mode personal|team] [--port ${MESH_DEFAULT_PORT}] [--name <label>] [--email <email>] [--password <pw> | --password-stdin] [--data-dir <dir>] [--json]
  lodynest mesh status [--data-dir <dir>] [--json]
  lodynest mesh start [--role primary|standby|recovery-readonly] [--listen-host 0.0.0.0] [--data-dir <dir>]
  lodynest mesh upgrade-team --email <email> [--password <pw> | --password-stdin] [--name <display>] [--data-dir <dir>] [--json]
  lodynest mesh pair [--lan-code] [--ttl-sec 300] [--wait] [--data-dir <dir>] [--json]
  lodynest mesh approve <lookupId> --secret <pairSecret> [--data-dir <dir>] [--json]
  lodynest mesh join <pair-uri|invite-uri|lan-code> [--resume] [--wait] [--origin <https://...>] [--session <id>] [--role personal|headless-host] [--device-name <name>] [--email <e>] [--password <p> | --password-stdin] [--display-name <d>] [--data-dir <dir>] [--json]
  lodynest mesh devices [--data-dir <dir>] [--json]
  lodynest mesh revoke-device <deviceId> [--reason <text>] [--data-dir <dir>] [--json]
  lodynest mesh block-peer <deviceId> [--reason <text>] [--data-dir <dir>] [--json]
  lodynest mesh unblock-peer <deviceId> [--data-dir <dir>] [--json]
  lodynest mesh share <workspaceId> --to <accountId> [--session <id> | --sessions <a,b> | --include-future] [--capabilities read,propose,execute] [--relay-only] [--data-dir <dir>] [--json]
  lodynest mesh grants [--data-dir <dir>] [--json]
  lodynest mesh revoke-grant <grantId> [--data-dir <dir>] [--json]
  lodynest mesh migrate-execution <workspaceId> <sessionId> --to <deviceId> [--data-dir <dir>] [--json]`);
}

function printTeamHelp(): void {
  console.log(`Usage:
  lodynest team invite [--role member|admin] [--uses 1] [--ttl-hours 24] [--approval signed-offer|explicit] [--email <target>] [--note <text>] [--data-dir <dir>] [--json]
  lodynest team members [--data-dir <dir>] [--json]
  lodynest team remove <accountId> [--reason <text>] [--data-dir <dir>] [--json]
  lodynest team backup [--out <path>] [--data-dir <dir>] [--json]
  lodynest team audit [--data-dir <dir>] [--json]`);
}

export async function handleMeshCommand(args: readonly string[]): Promise<void> {
  const sub = args[0];
  const { flags, positionals } = parseFlags(args.slice(1));
  const json = flags.json === true;

  if (!sub || sub === '--help' || sub === '-h') {
    printMeshHelp();
    return;
  }

  const { node, adapter } = createCliMeshNode(flags);
  try {
    if (sub === 'status') {
      const snap = node.getSnapshot();
      if (json) {
        console.log(JSON.stringify(snap, null, 2));
        return;
      }
      console.log(`Mesh initialized : ${snap.initialized}`);
      console.log(`Network          : ${snap.networkName ?? '-'} (${snap.networkMode ?? '-'})`);
      console.log(`Network ID       : ${snap.networkId ?? '-'}`);
      console.log(`Device           : ${snap.deviceName} [${snap.deviceFingerprint ?? '-'}] (${snap.deviceClass})`);
      console.log(`Center role/port : ${snap.centerRole ?? 'peer-only'} / ${snap.listenPort ?? '-'}`);
      console.log(`Control term/seq : term=${snap.controlTerm} seq=${snap.latestSeq}`);
      console.log(`Counts           : accounts=${snap.accountsCount} devices=${snap.devicesCount} grants=${snap.grantsCount}`);
      return;
    }

    if (sub === 'create') {
      const modeRaw = (getStringFlag(flags, 'mode') ?? 'personal').toLowerCase();
      if (modeRaw !== 'personal' && modeRaw !== 'team') {
        throw new Error(`Invalid --mode "${modeRaw}". Use "personal" or "team".`);
      }
      const port = parseIntInRange(getStringFlag(flags, 'port'), MESH_DEFAULT_PORT, 0, 65535, '--port');
      const snap = await node.createNetwork({
        mode: modeRaw as MeshNetworkMode,
        networkName: getStringFlag(flags, 'name'),
        port,
        listenHost: getStringFlag(flags, 'listen-host') ?? '0.0.0.0',
        allowPortFallback: modeRaw === 'personal' && flags['strict-port'] !== true,
        ownerDisplayName: getStringFlag(flags, 'display-name'),
        ownerEmail: getStringFlag(flags, 'email'),
        ownerPassword: resolvePasswordFlag(flags),
        deviceName: getStringFlag(flags, 'device-name'),
      });
      await node.stop();
      if (json) {
        console.log(JSON.stringify(snap, null, 2));
        return;
      }
      console.log(`Created LodyNest Mesh (${snap.networkMode}) on port ${snap.listenPort}`);
      console.log(`  Network ID  : ${snap.networkId}`);
      console.log(`  Device ID   : ${snap.deviceId} (${snap.deviceFingerprint})`);
      console.log(`  CA Pin      : ${snap.caFingerprint ?? '-'}`);
      return;
    }

    if (sub === 'start') {
      const roleRaw = getStringFlag(flags, 'role');
      if (
        roleRaw !== undefined &&
        roleRaw !== 'primary' &&
        roleRaw !== 'standby' &&
        roleRaw !== 'recovery-readonly'
      ) {
        throw new Error(`Invalid --role "${roleRaw}". Use primary, standby, or recovery-readonly.`);
      }
      const snap = await node.start({
        overrideRole: roleRaw,
        listenHost: getStringFlag(flags, 'listen-host') ?? '0.0.0.0',
      });
      console.log(
        `LodyNest Mesh running (${snap.networkMode}, role=${snap.centerRole ?? 'peer'}, port=${snap.listenPort ?? 'outbound-only'})`
      );
      await new Promise<void>((resolve) => {
        const shutdown = () => {
          void node.stop().finally(() => resolve());
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
      return;
    }

    if (sub === 'upgrade-team') {
      const email = getStringFlag(flags, 'email');
      const password = resolvePasswordFlag(flags);
      if (!email || !password) {
        throw new Error('Missing required flags: --email <email> and --password <pw> (or --password-stdin)');
      }
      const listenHost = getStringFlag(flags, 'listen-host') ?? '127.0.0.1';
      await node.start({ listenHost });
      const snap = await node.upgradeToTeamMode({
        ownerEmail: email,
        ownerPassword: password,
        ownerDisplayName: getStringFlag(flags, 'name'),
      });
      await node.stop();
      if (json) {
        console.log(JSON.stringify(snap, null, 2));
        return;
      }
      console.log(`Switched network ${snap.networkId} to Team Mode (term=${snap.controlTerm}).`);
      return;
    }

    if (sub === 'pair') {
      const ttlSec = parseIntInRange(getStringFlag(flags, 'ttl-sec'), 300, 30, 86400, '--ttl-sec');
      const withLan = flags['lan-code'] === true;
      const shouldWait = flags.wait === true;
      const listenHost = getStringFlag(flags, 'listen-host') ?? (shouldWait ? '0.0.0.0' : '127.0.0.1');
      if (node.getSnapshot().initialized) {
        await node.start({ listenHost });
      }
      const res = await node.startPersonalPairing({
        ttlMs: ttlSec * 1000,
        withLanShortCode: withLan,
        enableMdns: withLan && shouldWait && flags['no-mdns'] !== true,
      });
      if (json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`Pairing URI (valid ${ttlSec}s):\n  ${res.pairUri}`);
        console.log(`Lookup ID   : ${res.lookupId}`);
        if (res.lanShortCode) {
          console.log(`LAN Short Code: ${res.lanShortCode} (session=${res.pairSessionId})`);
        }
      }
      if (shouldWait) {
        if (!json) {
          console.log(`Waiting up to ${ttlSec}s for joiner request (Ctrl+C to cancel)...`);
        }
        const deadline = Date.now() + ttlSec * 1000;
        let approved = false;
        while (Date.now() < deadline && !approved) {
          await new Promise((r) => setTimeout(r, 1_500));
          try {
            const done = await node.approvePersonalPairingRequest({
              lookupId: res.lookupId,
              pairSecret: res.pairSecret,
            });
            approved = true;
            if (!json) {
              console.log(`Approved pairing for ${done.deviceName} (${done.approvedDeviceId}).`);
            }
          } catch {
            // Still waiting for joiner to post request
          }
        }
      }
      await node.stop();
      return;
    }

    if (sub === 'approve') {
      const lookupId = positionals[0];
      const pairSecret = getStringFlag(flags, 'secret');
      if (!lookupId || !pairSecret) {
        throw new Error('Usage: lodynest mesh approve <lookupId> --secret <pairSecret>');
      }
      const res = await withReachableCenter(node, '127.0.0.1', () =>
        node.approvePersonalPairingRequest({ lookupId, pairSecret })
      );
      if (json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`Approved device ${res.deviceName} (${res.approvedDeviceId}, class=${res.deviceClass}).`);
      return;
    }

    if (sub === 'join') {
      const roleRaw = getStringFlag(flags, 'role') ?? 'personal';
      if (roleRaw !== 'personal' && roleRaw !== 'headless-host') {
        throw new Error(`Invalid --role "${roleRaw}". Use "personal" or "headless-host".`);
      }

      if (flags.resume === true) {
        const savedPending = node.loadPendingPairState();
        if (!savedPending) {
          throw new Error('No pending pairing request found to resume.');
        }
        const snap = await node.finalizePersonalPairingJoin({ pending: savedPending });
        await node.stop();
        if (json) {
          console.log(JSON.stringify({ status: 'joined', snapshot: snap }, null, 2));
          return;
        }
        console.log(`Completed pairing into ${snap.networkName} (${snap.networkId}).`);
        return;
      }

      const rawInput = positionals[0] ?? getStringFlag(flags, 'code');
      if (!rawInput) {
        throw new Error('Missing pairing code or invite URI');
      }
      const classified = classifyMeshJoinInput(rawInput);
      if (classified.kind === 'team-invite-uri') {
        const email = getStringFlag(flags, 'email');
        const password = resolvePasswordFlag(flags);
        const displayName = getStringFlag(flags, 'display-name') ?? email?.split('@')[0] ?? 'Member';
        if (!email || !password) {
          throw new Error('Team invite join requires --email <email> and --password <password> (or --password-stdin)');
        }
        const joined = await node.joinTeamWithInvite({
          inviteUri: rawInput,
          email,
          displayName,
          password,
          deviceName: getStringFlag(flags, 'device-name'),
          deviceClass: roleRaw,
        });
        await node.stop();
        if (json) {
          console.log(JSON.stringify(joined, null, 2));
          return;
        }
        console.log(
          joined.status === 'admitted'
            ? `Joined Team Mesh ${joined.snapshot.networkName} as ${displayName} (${roleRaw}).`
            : `Join request submitted (${joined.approvalId}). Verification code: ${joined.verificationCode}`
        );
        return;
      }
      if (classified.kind === 'personal-pair-uri') {
        const pending = await node.submitPersonalPairingRequest({
          pairUri: rawInput,
          deviceName: getStringFlag(flags, 'device-name'),
          deviceClass: roleRaw,
        });
        if (flags.wait === true) {
          const deadline = Date.now() + 300_000;
          while (Date.now() < deadline) {
            try {
              const snap = await node.finalizePersonalPairingJoin({ pending });
              await node.stop();
              if (json) {
                console.log(JSON.stringify({ status: 'joined', snapshot: snap }, null, 2));
                return;
              }
              console.log(`Paired with ${snap.networkName} (${snap.networkId}).`);
              return;
            } catch {
              await new Promise((r) => setTimeout(r, 1_500));
            }
          }
          throw new Error('Timed out waiting for owner pairing approval; run "lodynest mesh join --resume" once approved.');
        }
        if (json) {
          console.log(
            JSON.stringify(
              {
                status: 'awaiting_owner_approval',
                lookupId: pending.lookupId,
                deviceId: pending.pendingSecret.deviceId,
                fingerprint: formatShortDeviceFingerprint(pending.pendingSecret.deviceId),
              },
              null,
              2
            )
          );
          return;
        }
        console.log(
          `Pairing request submitted (lookupId=${pending.lookupId}, device=${formatShortDeviceFingerprint(pending.pendingSecret.deviceId)}). Approve on your existing device, then run "lodynest mesh join --resume".`
        );
        return;
      }
      if (classified.kind === 'lan-short-code') {
        let origin = getStringFlag(flags, 'origin');
        let pairSessionId = getStringFlag(flags, 'session');
        if (!origin || !pairSessionId) {
          const peers = await node.discoverLanPairingPeers(2_500);
          if (peers.length === 0) {
            throw new Error(
              'No LAN pairing peers discovered via mDNS. Pass --origin https://<host>:<port> --session <pairSessionId> explicitly or use the full pairing URI.'
            );
          }
          origin = origin ?? `https://${peers[0]!.host}:${peers[0]!.port}`;
          pairSessionId = pairSessionId ?? peers[0]!.pairSessionId;
        }
        const lanRes = await node.joinWithLanShortCode({
          origin,
          pairSessionId,
          shortCode: classified.formattedCode,
          deviceName: getStringFlag(flags, 'device-name'),
          deviceClass: roleRaw,
        });
        if (json) {
          console.log(
            JSON.stringify(
              {
                status: 'lan_spake2_verified',
                origin,
                pairSessionId,
                initiatorId: lanRes.initiatorId,
                deviceId: lanRes.pendingSecret.deviceId,
                fingerprint: formatShortDeviceFingerprint(lanRes.pendingSecret.deviceId),
              },
              null,
              2
            )
          );
          return;
        }
        console.log(
          `LAN short code verified with ${lanRes.initiatorId} (device=${formatShortDeviceFingerprint(lanRes.pendingSecret.deviceId)}). Awaiting owner approval.`
        );
        return;
      }
      throw new Error(`Input classified as ${classified.kind}; use "lodynest cloud connect".`);
    }

    if (sub === 'devices') {
      const state = node.verifiedState;
      const devices = state
        ? [...state.devices.values()].map((d) => ({
            deviceId: d.deviceId,
            fingerprint: formatShortDeviceFingerprint(d.deviceId),
            accountId: d.accountId,
            deviceName: d.deviceName,
            deviceClass: d.deviceClass,
            generation: d.generation.slice(0, 12),
            active: d.active,
          }))
        : [];
      if (json) {
        console.log(JSON.stringify({ devices }, null, 2));
        return;
      }
      for (const d of devices) {
        console.log(
          `- ${d.deviceName} [${d.fingerprint}] class=${d.deviceClass} active=${d.active} account=${d.accountId}`
        );
      }
      return;
    }

    if (sub === 'revoke-device') {
      const targetDeviceId = positionals[0];
      if (!targetDeviceId) throw new Error('Missing <deviceId>');
      const next = await withReachableCenter(node, '127.0.0.1', async () => {
        const dev = node.verifiedState?.devices.get(targetDeviceId);
        if (!dev) throw new Error(`Device ${targetDeviceId} not found`);
        return await node.revokeDevice(dev.accountId, targetDeviceId, getStringFlag(flags, 'reason'));
      });
      if (json) {
        console.log(JSON.stringify({ ok: true, latestSeq: next.latestSeq }, null, 2));
        return;
      }
      console.log(`Revoked device ${targetDeviceId} at seq=${next.latestSeq}.`);
      return;
    }

    if (sub === 'block-peer') {
      const targetDeviceId = positionals[0];
      if (!targetDeviceId) throw new Error('Missing <deviceId>');
      node.blockPeerLocally(targetDeviceId, getStringFlag(flags, 'reason'));
      if (json) {
        console.log(JSON.stringify({ ok: true, blocked: targetDeviceId }, null, 2));
        return;
      }
      console.log(`Blocked peer ${targetDeviceId} on this device.`);
      return;
    }

    if (sub === 'unblock-peer') {
      const targetDeviceId = positionals[0];
      if (!targetDeviceId) throw new Error('Missing <deviceId>');
      node.unblockPeerLocally(targetDeviceId);
      if (json) {
        console.log(JSON.stringify({ ok: true, unblocked: targetDeviceId }, null, 2));
        return;
      }
      console.log(`Unblocked peer ${targetDeviceId}.`);
      return;
    }

    if (sub === 'share') {
      const workspaceId = positionals[0];
      const granteeAccountId = getStringFlag(flags, 'to');
      if (!workspaceId || !granteeAccountId) {
        throw new Error('Usage: lodynest mesh share <workspaceId> --to <accountId> [...]');
      }
      const singleSession = getStringFlag(flags, 'session');
      const multiSessions = getStringFlag(flags, 'sessions');
      const includeFuture = flags['include-future'] === true;
      let scope: MeshGrantScope;
      if (singleSession) {
        scope = { kind: 'session', workspaceId, sessionId: singleSession };
      } else if (multiSessions) {
        scope = {
          kind: 'selectedSessions',
          workspaceId,
          sessionIds: multiSessions.split(',').map((s) => s.trim()).filter(Boolean),
        };
      } else {
        let snapshotIds: string[] = [];
        try {
          const existingSessions = await adapter.listSessions(workspaceId);
          snapshotIds = existingSessions.map((s) => s.sessionId).filter(Boolean);
        } catch {
          // Local CLI offline; keep empty snapshot unless --include-future is set
        }
        scope = {
          kind: 'workspace',
          workspaceId,
          sessionIdsSnapshot: snapshotIds,
          includeFutureSessions: includeFuture,
        };
      }
      const capTokens = new Set(
        (getStringFlag(flags, 'capabilities') ?? 'read')
          .split(',')
          .map((s) => s.trim().toLowerCase())
      );
      const capabilities: MeshGrantCapabilities = {
        read: capTokens.has('read') || capTokens.has('propose') || capTokens.has('execute'),
        propose: capTokens.has('propose') || capTokens.has('execute'),
        execute: capTokens.has('execute'),
        executeToolPolicy:
          flags['inherit-tool-policy'] === true ? 'inherit-session' : 'owner-approve-sensitive',
        hostTerminal: capTokens.has('terminal'),
        hostFiles: capTokens.has('files'),
      };
      const grant = await withReachableCenter(node, '127.0.0.1', () =>
        node.upsertGrant({
          granteeAccountId,
          scope,
          capabilities,
          transportPolicy: flags['relay-only'] === true ? 'relay-only' : 'direct-or-relay',
        })
      );
      if (json) {
        console.log(JSON.stringify(grant, null, 2));
        return;
      }
      console.log(`Granted ${grant.grantId} (v${grant.grantVersion}) to ${granteeAccountId}.`);
      return;
    }

    if (sub === 'grants') {
      const grants = node.verifiedState ? [...node.verifiedState.grants.values()] : [];
      if (json) {
        console.log(JSON.stringify({ grants }, null, 2));
        return;
      }
      for (const g of grants) {
        console.log(
          `- ${g.grantId} v${g.grantVersion} revoked=${g.revoked} to=${g.granteeAccountId} scope=${g.scope.kind}:${g.scope.workspaceId} policy=${g.transportPolicy}`
        );
      }
      return;
    }

    if (sub === 'revoke-grant') {
      const grantId = positionals[0];
      if (!grantId) throw new Error('Missing <grantId>');
      const revoked = await withReachableCenter(node, '127.0.0.1', () => node.revokeGrant(grantId));
      if (json) {
        console.log(JSON.stringify(revoked, null, 2));
        return;
      }
      console.log(`Revoked grant ${revoked.grantId} (v${revoked.grantVersion}).`);
      return;
    }

    if (sub === 'migrate-execution') {
      const workspaceId = positionals[0];
      const sessionId = positionals[1];
      const toDeviceId = getStringFlag(flags, 'to');
      if (!workspaceId || !sessionId || !toDeviceId) {
        throw new Error('Usage: lodynest mesh migrate-execution <workspaceId> <sessionId> --to <deviceId>');
      }
      const mig = await withReachableCenter(node, '127.0.0.1', () =>
        node.migrateExecutionOwnership({ workspaceId, sessionId, toDeviceId })
      );
      if (json) {
        console.log(JSON.stringify(mig, null, 2));
        return;
      }
      console.log(`Migrated execution of ${workspaceId}/${sessionId} to ${toDeviceId} (executionEpoch=${mig.executionEpoch}).`);
      return;
    }

    throw new Error(`Unknown mesh subcommand "${sub}". Run "lodynest mesh --help".`);
  } finally {
    await node.stop();
    node.close();
  }
}

export async function handleTeamCommand(args: readonly string[]): Promise<void> {
  const sub = args[0];
  const { flags, positionals } = parseFlags(args.slice(1));
  const json = flags.json === true;

  if (!sub || sub === '--help' || sub === '-h') {
    printTeamHelp();
    return;
  }

  const { node } = createCliMeshNode(flags);
  try {
    if (sub === 'invite') {
      const roleRaw = getStringFlag(flags, 'role') ?? 'member';
      if (roleRaw !== 'admin' && roleRaw !== 'member') {
        throw new Error(`Invalid --role "${roleRaw}". Use "member" or "admin".`);
      }
      const approvalRaw = getStringFlag(flags, 'approval') ?? 'signed-offer';
      if (approvalRaw !== 'signed-offer' && approvalRaw !== 'explicit') {
        throw new Error(`Invalid --approval "${approvalRaw}". Use "signed-offer" or "explicit".`);
      }
      const maxUses = parseIntInRange(getStringFlag(flags, 'uses'), 1, 1, 10_000, '--uses');
      const ttlHours = parseIntInRange(getStringFlag(flags, 'ttl-hours'), 24, 1, 8760, '--ttl-hours');
      const inv = await withReachableCenter(node, '127.0.0.1', () =>
        node.createTeamInvite({
          role: roleRaw,
          maxUses,
          ttlHours,
          approvalMode: approvalRaw,
          targetEmail: getStringFlag(flags, 'email'),
          note: getStringFlag(flags, 'note'),
        })
      );
      if (json) {
        console.log(JSON.stringify(inv, null, 2));
        return;
      }
      console.log(`Team invite created (${inv.inviteId}):\n  ${inv.inviteUri}`);
      return;
    }

    if (sub === 'members') {
      const members = node.verifiedState ? [...node.verifiedState.accounts.values()] : [];
      if (json) {
        console.log(JSON.stringify({ members }, null, 2));
        return;
      }
      for (const m of members) {
        console.log(
          `- ${m.displayName} (${m.accountId}) role=${m.role} active=${m.active} membership=${m.membershipId}`
        );
      }
      return;
    }

    if (sub === 'remove') {
      const accountId = positionals[0];
      if (!accountId) throw new Error('Missing <accountId>');
      const next = await withReachableCenter(node, '127.0.0.1', () =>
        node.removeTeamAccount(accountId, getStringFlag(flags, 'reason'))
      );
      if (json) {
        console.log(JSON.stringify({ ok: true, latestSeq: next.latestSeq }, null, 2));
        return;
      }
      console.log(`Removed team account ${accountId} at seq=${next.latestSeq}.`);
      return;
    }

    if (sub === 'backup') {
      const backup = await withReachableCenter(node, '127.0.0.1', () =>
        node.exportTeamCenterBackup()
      );
      const outPath = getStringFlag(flags, 'out');
      if (outPath) {
        const resolved = path.resolve(outPath);
        fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
        fs.writeFileSync(resolved, `${JSON.stringify(backup, null, 2)}\n`, { mode: 0o600 });
      }
      if (json) {
        // When writing to a file, only print non-sensitive summary metadata to stdout (never dump full backup/auth store!).
        console.log(
          JSON.stringify(
            outPath
              ? {
                  ok: true,
                  outPath: path.resolve(outPath),
                  networkId: backup.networkId,
                  controlTerm: backup.controlTerm,
                  latestSeq: backup.latestSeq,
                  exportedAt: backup.exportedAt,
                }
              : { ok: true, outPath: null, ...backup },
            null,
            2
          )
        );
        return;
      }
      console.log(
        `Exported Team Center backup (network=${backup.networkId}, term=${backup.controlTerm}, seq=${backup.latestSeq})${outPath ? ` -> ${outPath}` : ''}`
      );
      return;
    }

    if (sub === 'audit') {
      const entries = node.sqliteStore.listAuditLog(100);
      if (json) {
        console.log(JSON.stringify({ entries }, null, 2));
        return;
      }
      for (const e of entries) {
        console.log(`[${new Date(e.createdAt).toISOString()}] ${e.action} actor=${e.actorAccountId} target=${e.targetId}`);
      }
      return;
    }

    throw new Error(`Unknown team subcommand "${sub}". Run "lodynest team --help".`);
  } finally {
    await node.stop();
    node.close();
  }
}
