import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerConfig, ServerPaths, ServerSecrets } from './config.ts';
import type { ManagedProcessSpec } from './runtimes.ts';

export interface RuntimeBinaryTarget {
  platform: NodeJS.Platform;
  arch: string;
  assetName: string;
  downloadUrl: string;
}

/**
 * Default pinned Convex self-hosted `convex-local-backend` release tag.
 * Operators can override via `LODYNEST_CONVEX_RELEASE_TAG` or bring a pre-installed binary
 * via `LODYNEST_CONVEX_BINARY`.
 */
export const DEFAULT_CONVEX_BACKEND_TAG = 'precompiled-2025-11-18-8c24f50';

const PLATFORM_ARCH_TO_TRIPLE: Readonly<Record<string, string>> = {
  'darwin:arm64': 'aarch64-apple-darwin',
  'darwin:x64': 'x86_64-apple-darwin',
  'linux:x64': 'x86_64-unknown-linux-gnu',
  'linux:arm64': 'aarch64-unknown-linux-gnu',
};

export function resolveConvexBackendTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  releaseTag: string = process.env.LODYNEST_CONVEX_RELEASE_TAG || DEFAULT_CONVEX_BACKEND_TAG
): RuntimeBinaryTarget | null {
  const triple = PLATFORM_ARCH_TO_TRIPLE[`${platform}:${arch}`];
  if (!triple) return null;
  const assetName = `convex-local-backend-${triple}.zip`;
  return {
    platform,
    arch,
    assetName,
    downloadUrl: `https://github.com/get-convex/convex-backend/releases/download/${releaseTag}/${assetName}`,
  };
}

export function verifyFileSha256(filePath: string, expectedSha256Hex: string): boolean {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toLowerCase() === expectedSha256Hex.trim().toLowerCase();
}

export function resolveConvexBackendBinaryPath(paths: ServerPaths): string | null {
  const envOverride = process.env.LODYNEST_CONVEX_BINARY?.trim();
  if (envOverride && fs.existsSync(envOverride)) {
    return envOverride;
  }
  const managedPath = path.join(paths.root, 'bin', 'convex-local-backend');
  if (fs.existsSync(managedPath)) {
    return managedPath;
  }
  return null;
}

/**
 * Builds the environment variables passed to Convex backend deployment / actions
 * (SITE_URL, Better Auth secret, Ed25519 Streams JWT signing key, bootstrap invite).
 */
export function buildConvexBackendEnv(input: {
  config: ServerConfig;
  secrets: ServerSecrets;
  bootstrapInviteCode?: string;
}): Record<string, string> {
  return {
    SITE_URL: input.config.publicOrigin,
    BETTER_AUTH_SECRET: input.secrets.betterAuthSecret,
    LODYNEST_STREAMS_JWT_PRIVATE_KEY_PEM: input.secrets.streamsJwtPrivateKeyPem,
    LODYNEST_REQUIRE_INVITE: '1',
    ...(input.bootstrapInviteCode
      ? { LODYNEST_BOOTSTRAP_INVITE_CODE: input.bootstrapInviteCode }
      : {}),
  };
}

/**
 * Builds the `ManagedProcessSpec` for running embedded `convex-local-backend`
 * strictly bound to loopback `127.0.0.1` (`3210` RPC + `3211` HTTP Actions)
 * backed by local SQLite inside `paths.convexDataDir`.
 */
export function buildConvexBackendProcessSpec(input: {
  binaryPath: string;
  paths: ServerPaths;
  config: ServerConfig;
  secrets: ServerSecrets;
}): ManagedProcessSpec {
  const sqliteFile = path.join(input.paths.convexDataDir, 'convex_local_backend.sqlite3');
  const storageDir = path.join(input.paths.convexDataDir, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  return {
    name: 'convex-local-backend',
    command: input.binaryPath,
    args: [
      '--port',
      String(input.config.ports.convexRpcPort),
      '--site-proxy-port',
      String(input.config.ports.convexHttpPort),
      '--interface',
      '127.0.0.1',
      '--instance-name',
      input.secrets.convexInstanceName,
      '--instance-secret',
      input.secrets.convexInstanceSecret,
      '--local-storage',
      storageDir,
      sqliteFile,
    ],
    cwd: input.paths.convexDataDir,
    env: buildConvexBackendEnv({ config: input.config, secrets: input.secrets }),
    autoRestart: true,
    maxRestarts: 10,
  };
}

/**
 * Builds the optional `ManagedProcessSpec` for `iroh-relay` bound strictly to
 * `127.0.0.1:<irohRelayPort>` (reverse-proxied via single-origin HTTPS gateway
 * ONLY when `config.irohEnabled` is true with public-trusted/MagicDNS TLS).
 */
export function buildIrohRelayProcessSpec(input: {
  binaryPath?: string;
  port: number;
}): ManagedProcessSpec {
  return {
    name: 'iroh-relay',
    command: input.binaryPath ?? 'iroh-relay',
    args: ['--dev', '--http-listen-addr', `127.0.0.1:${input.port}`],
    optional: true,
    autoRestart: true,
    maxRestarts: 5,
  };
}
