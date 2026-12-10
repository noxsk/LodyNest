import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MachineId, SessionId, WorkspaceId } from '@lody/shared';
import {
  resolveAccountProfileLegacy,
  resolveGitIdentityPreferenceLegacy,
} from '../src/session/git-identity-policy';
import { buildGitHubNoreplyEmail } from '../src/session/git-identity';
import { Session } from '../src/session/session';
import { SessionManager } from '../src/session/session-manager';
import type { SessionConfig } from '../src/session/types';
import type { LoroDocumentManager } from '../src/lib/loro/doc';
import type { Logger } from '../src/utils/logger';
import { createTestCloudPort } from './test-cloud-port';

describe('buildGitHubNoreplyEmail', () => {
  it('builds the canonical id+login attribution address', () => {
    expect(buildGitHubNoreplyEmail('1234567', 'ada')).toBe('1234567+ada@users.noreply.github.com');
  });

  it('trims surrounding whitespace', () => {
    expect(buildGitHubNoreplyEmail(' 1234567 ', ' ada ')).toBe(
      '1234567+ada@users.noreply.github.com'
    );
  });

  it('returns undefined without both a numeric account id and a login', () => {
    expect(buildGitHubNoreplyEmail('1234567', undefined)).toBeUndefined();
    expect(buildGitHubNoreplyEmail(undefined, 'ada')).toBeUndefined();
    expect(buildGitHubNoreplyEmail('', 'ada')).toBeUndefined();
    // A non-numeric id is not a GitHub account id; the address would not attribute.
    expect(buildGitHubNoreplyEmail('not-an-id', 'ada')).toBeUndefined();
  });
});

describe('bounded Git identity account lookup', () => {
  const logger = { debug: () => {}, warn: () => {} };
  afterEach(() => vi.useRealTimers());

  it('returns the resolved account profile including GitHub metadata', async () => {
    const profile = {
      name: 'Owner',
      email: 'owner@example.com',
      githubLogin: 'owner-gh',
      githubAccountId: '42',
    };
    expect(await resolveAccountProfileLegacy(async () => profile, logger, 'test')).toEqual(profile);
  });

  it('falls back to undefined when the account lookup hangs or fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const pending = resolveAccountProfileLegacy(() => new Promise(() => {}), logger, 'test');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await pending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    await expect(
      resolveAccountProfileLegacy(
        async () => {
          throw new Error('offline');
        },
        logger,
        'test'
      )
    ).resolves.toBeUndefined();
  });

  it('cancels promptly without hanging timers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const request = Promise.withResolvers<{ name: string; email: string } | null>();
    const controller = new AbortController();
    const pending = resolveAccountProfileLegacy(
      () => request.promise,
      logger,
      'test',
      controller.signal
    );
    const rejected = expect(pending).rejects.toThrow('cancelled');
    controller.abort(new Error('cancelled'));
    await rejected;
    request.reject(new Error('late failure'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds WorkspaceFlock preference lookups and falls back to undefined on timeout or failure', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const pending = resolveGitIdentityPreferenceLegacy(() => new Promise(() => {}), logger, 'test');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await pending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    await expect(
      resolveGitIdentityPreferenceLegacy(
        async () => {
          throw new Error('flock failed');
        },
        logger,
        'test'
      )
    ).resolves.toBeUndefined();
  });

  it('skips cloud account lookup and disables env injection by default in SessionManager', async () => {
    const resolveWorkspaceUser = vi.fn(async () => ({
      id: 'guest',
      name: 'Guest',
      email: 'guest@example.com',
    }));
    const cloudPort = createTestCloudPort({
      kind: 'cloud',
      identity: { userId: 'owner', token: 'token' },
      access: { resolveWorkspaceUser },
    });
    const workspaceDoc = {
      repo: {
        openFlockDoc: async () => ({
          flock: { scan: () => [] },
        }),
      },
    } as unknown as LoroDocumentManager;
    const manager = new SessionManager(
      logger as unknown as Logger,
      'token',
      'machine-1' as MachineId,
      'ws-1' as WorkspaceId,
      workspaceDoc,
      { cloudPort }
    );

    const resolved = await manager.resolveGitIdentityOptions('guest');
    expect(resolved).toEqual({
      preferMachineIdentity: false,
      preference: { mode: 'auto', overrideMyMachine: false, injectEnv: false, updatedAt: 0 },
    });
    expect(resolveWorkspaceUser).not.toHaveBeenCalled();
  });

  it('uses an injected clock for account-profile TTL caching when injectEnv is enabled and bounds stalled preference reads in SessionManager', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let now = 1_000;
    let callCount = 0;
    const resolveWorkspaceUser = vi.fn(async () => {
      callCount += 1;
      return {
        id: 'guest',
        name: `Guest ${callCount}`,
        email: `guest-${callCount}@example.com`,
      };
    });
    const cloudPort = createTestCloudPort({
      kind: 'cloud',
      identity: { userId: 'owner', token: 'token' },
      access: { resolveWorkspaceUser },
    });
    let stallFlock = false;
    const workspaceDoc = {
      repo: {
        openFlockDoc: () =>
          stallFlock
            ? new Promise(() => {})
            : Promise.resolve({
                flock: {
                  scan: () => [
                    {
                      key: ['gitId', 'guest'],
                      value: { m: 'd', i: true, u: 1 },
                    },
                  ],
                },
              }),
      },
    } as unknown as LoroDocumentManager;
    const manager = new SessionManager(
      logger as unknown as Logger,
      'token',
      'machine-1' as MachineId,
      'ws-1' as WorkspaceId,
      workspaceDoc,
      { cloudPort, now: () => now }
    );

    const first = await manager.resolveGitIdentityOptions('guest');
    expect(first).toMatchObject({
      preferMachineIdentity: false,
      preference: { mode: 'auto', overrideMyMachine: false, injectEnv: true },
      accountProfile: { name: 'Guest 1', email: 'guest-1@example.com' },
    });

    now += 4 * 60_000;
    const second = await manager.resolveGitIdentityOptions('guest');
    expect(second.accountProfile).toEqual({ name: 'Guest 1', email: 'guest-1@example.com' });
    expect(resolveWorkspaceUser).toHaveBeenCalledTimes(1);

    now += 2 * 60_000;
    const third = await manager.resolveGitIdentityOptions('guest');
    expect(third.accountProfile).toEqual({ name: 'Guest 2', email: 'guest-2@example.com' });
    expect(resolveWorkspaceUser).toHaveBeenCalledTimes(2);

    // When the preference read stalls, it bounds to 3 seconds and fails safe to injectEnv: false.
    stallFlock = true;
    const stalledPending = manager.resolveGitIdentityOptions('guest');
    await vi.advanceTimersByTimeAsync(3_000);
    const stalled = await stalledPending;
    expect(stalled).toEqual({
      preferMachineIdentity: false,
      preference: { mode: 'auto', overrideMyMachine: false, injectEnv: false, updatedAt: 0 },
    });
    expect(resolveWorkspaceUser).toHaveBeenCalledTimes(2);
  });

  it('never injects GIT_AUTHOR_*/GIT_COMMITTER_* into Session config.env by default and cleans them up when disabled', () => {
    const config: SessionConfig = {
      sessionId: 'session-1' as SessionId,
      workspaceId: 'ws-1' as WorkspaceId,
      requesterUserId: 'user-1',
      machineId: 'machine-1',
      agentCliType: 'builtin',
      agentType: 'claude',
      mcpServerIds: [],
      userName: '',
      userEmail: '',
      env: {},
    };
    const session = new Session(config, logger as unknown as Logger, '/tmp/non-repo-parent');

    // Default (injectEnv=false): neither owner nor shared/remote sessions inject LodyAI env vars.
    session.updateGitIdentity('', '', 'user-1', {
      preferMachineIdentity: true,
      machine: {
        effective: {},
        untrustedRepositoryIdentity: false,
        repositoryIdentity: false,
        userLevel: () => ({}),
      },
    });
    expect(config.env).toEqual({});

    session.updateGitIdentity('', '', 'user-2', {
      preferMachineIdentity: false,
    });
    expect(config.env).toEqual({});

    // Turning injectEnv ON exports GIT_AUTHOR_*/GIT_COMMITTER_*.
    session.updateGitIdentity('', '', 'user-2', {
      preferMachineIdentity: false,
      preference: {
        mode: 'custom',
        overrideMyMachine: false,
        injectEnv: true,
        customName: 'Alice Work',
        customEmail: 'alice@corp.example',
        updatedAt: 100,
      },
    });
    expect(config.env).toEqual({
      GIT_AUTHOR_NAME: 'Alice Work',
      GIT_COMMITTER_NAME: 'Alice Work',
      GIT_AUTHOR_EMAIL: 'alice@corp.example',
      GIT_COMMITTER_EMAIL: 'alice@corp.example',
    });

    // Turning injectEnv back OFF removes all previously injected variables.
    session.updateGitIdentity('', '', 'user-2', {
      preferMachineIdentity: false,
      preference: {
        mode: 'custom',
        overrideMyMachine: false,
        injectEnv: false,
        customName: 'Alice Work',
        customEmail: 'alice@corp.example',
        updatedAt: 200,
      },
    });
    expect(config.env).toEqual({});
  });
});
