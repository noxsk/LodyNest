import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import type { ServerConfig, ServerPaths, ServerSecrets } from './config.ts';
import type { ManagedProcessSpec } from './runtimes.ts';

export interface RuntimeBinaryTarget {
  platform: NodeJS.Platform;
  arch: string;
  assetName: string;
  binaryFileName: string;
  downloadUrl: string;
}

export interface DownloadProgressInfo {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

/**
 * Default pinned Convex self-hosted `convex-local-backend` release tag.
 * Operators can override via `LODYNEST_CONVEX_RELEASE_TAG` or bring a pre-installed binary
 * via `LODYNEST_CONVEX_BINARY`.
 */
export const DEFAULT_CONVEX_BACKEND_TAG = 'precompiled-2026-12-05-0aaf393';

const PLATFORM_ARCH_TO_TRIPLE: Readonly<Record<string, string>> = {
  'darwin:arm64': 'aarch64-apple-darwin',
  'darwin:x64': 'x86_64-apple-darwin',
  'linux:x64': 'x86_64-unknown-linux-gnu',
  'linux:arm64': 'aarch64-unknown-linux-gnu',
  'win32:x64': 'x86_64-pc-windows-msvc',
};

export function resolveConvexBackendTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  releaseTag: string = process.env.LODYNEST_CONVEX_RELEASE_TAG || DEFAULT_CONVEX_BACKEND_TAG
): RuntimeBinaryTarget | null {
  const triple = PLATFORM_ARCH_TO_TRIPLE[`${platform}:${arch}`];
  if (!triple) return null;
  const assetName = `convex-local-backend-${triple}.zip`;
  const binaryFileName = platform === 'win32' ? 'convex-local-backend.exe' : 'convex-local-backend';
  return {
    platform,
    arch,
    assetName,
    binaryFileName,
    downloadUrl: `https://github.com/get-convex/convex-backend/releases/download/${releaseTag}/${assetName}`,
  };
}

export function verifyFileSha256(filePath: string, expectedSha256Hex: string): boolean {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toLowerCase() === expectedSha256Hex.trim().toLowerCase();
}

export function resolveConvexBackendBinaryPath(paths: ServerPaths): string | null {
  const binName = process.platform === 'win32' ? 'convex-local-backend.exe' : 'convex-local-backend';
  const resourcesPath =
    typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0
      ? process.resourcesPath
      : undefined;
  const execDir = path.dirname(process.execPath);

  const candidates = [
    process.env.LODYNEST_CONVEX_BINARY?.trim(),
    path.join(paths.root, 'bin', binName),
    path.join(paths.runtimesDir, binName),
    resourcesPath ? path.join(resourcesPath, 'server', binName) : undefined,
    resourcesPath ? path.join(resourcesPath, 'bin', binName) : undefined,
    path.join(execDir, 'bin', binName),
    path.join(execDir, binName),
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

/**
 * Pure-Node ZIP single-entry extractor (supports Store method 0 and Deflate method 8)
 * so extracting `convex-local-backend-*.zip` works on macOS, Linux, Windows, Docker,
 * Electron, and SEA binaries with ZERO external `unzip` or PowerShell dependency.
 */
export function extractFileFromZipBuffer(
  zipBuffer: Buffer,
  matcher: (entryName: string) => boolean
): { fileName: string; data: Buffer } {
  const EOCD_SIG = 0x06054b50;
  const CD_SIG = 0x02014b50;
  const LFH_SIG = 0x04034b50;

  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65_557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: End of Central Directory not found');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > zipBuffer.length || zipBuffer.readUInt32LE(pos) !== CD_SIG) {
      throw new Error('Invalid ZIP archive: corrupt Central Directory entry');
    }
    const method = zipBuffer.readUInt16LE(pos + 10);
    const compressedSize = zipBuffer.readUInt32LE(pos + 20);
    const nameLen = zipBuffer.readUInt16LE(pos + 28);
    const extraLen = zipBuffer.readUInt16LE(pos + 30);
    const commentLen = zipBuffer.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(pos + 42);
    const entryName = zipBuffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (!matcher(entryName)) continue;

    if (
      localHeaderOffset + 30 > zipBuffer.length ||
      zipBuffer.readUInt32LE(localHeaderOffset) !== LFH_SIG
    ) {
      throw new Error(`Invalid ZIP archive: corrupt local header for ${entryName}`);
    }
    const lfhNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      return { fileName: path.basename(entryName), data: Buffer.from(compressed) };
    }
    if (method === 8) {
      return { fileName: path.basename(entryName), data: zlib.inflateRawSync(compressed) };
    }
    throw new Error(`Unsupported ZIP compression method ${method} for ${entryName}`);
  }

  throw new Error('Matching executable entry not found inside ZIP archive');
}

export interface EnsureConvexBinaryOptions {
  paths: ServerPaths;
  allowDownload?: boolean;
  downloadUrlOverride?: string;
  onProgress?: (progress: DownloadProgressInfo) => void;
  onStatus?: (message: string) => void;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
}

/**
 * Ensures `convex-local-backend` exists locally, automatically downloading and extracting
 * the platform-matched release archive with Range-resume retries when absent.
 */
export async function ensureConvexBackendBinary(
  options: EnsureConvexBinaryOptions
): Promise<string> {
  const existing = resolveConvexBackendBinaryPath(options.paths);
  if (existing) {
    return existing;
  }

  const target = resolveConvexBackendTarget();
  if (!target) {
    throw new Error(
      `Unsupported platform for embedded convex-local-backend: ${process.platform}/${process.arch}. ` +
        `Provide a custom binary via LODYNEST_CONVEX_BINARY.`
    );
  }
  if (options.allowDownload === false) {
    throw new Error(
      `convex-local-backend not found in ${path.join(options.paths.root, 'bin')}. ` +
        `Download ${target.downloadUrl} or set LODYNEST_CONVEX_BINARY.`
    );
  }

  const downloadUrl =
    options.downloadUrlOverride?.trim() ||
    process.env.LODYNEST_CONVEX_DOWNLOAD_URL?.trim() ||
    target.downloadUrl;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const binDir = path.join(options.paths.root, 'bin');
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });

  const partZipPath = path.join(binDir, `${target.assetName}.part`);
  const finalBinPath = path.join(binDir, target.binaryFileName);
  const tmpBinPath = path.join(binDir, `.${target.binaryFileName}.${process.pid}.tmp`);

  const maxRetries = options.maxRetries ?? 4;
  let lastError: unknown;

  options.onStatus?.(`Downloading ${target.assetName}…`);
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      let existingBytes = fs.existsSync(partZipPath) ? fs.statSync(partZipPath).size : 0;
      const headers: Record<string, string> = {
        'User-Agent': 'LodyNest-RuntimeDownloader/1.0',
      };
      if (existingBytes > 0) {
        headers.Range = `bytes=${existingBytes}-`;
      }

      const response = await fetchFn(downloadUrl, {
        method: 'GET',
        headers,
        redirect: 'follow',
      });

      if (response.status === 416 && existingBytes > 0) {
        // Already downloaded completely on disk; verify below
        break;
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} downloading ${downloadUrl}`);
      }

      const append = response.status === 206 && existingBytes > 0;
      if (!append) {
        existingBytes = 0;
      }

      const contentLengthHeader = response.headers.get('content-length');
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
      const totalBytes = Number.isFinite(contentLength)
        ? existingBytes + contentLength
        : null;

      if (!response.body) {
        const buf = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(partZipPath, buf);
        options.onProgress?.({
          downloadedBytes: buf.length,
          totalBytes: buf.length,
          percent: 100,
        });
      } else {
        const writeStream = fs.createWriteStream(partZipPath, {
          flags: append ? 'a' : 'w',
          mode: 0o600,
        });
        let downloaded = existingBytes;
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
              if (!writeStream.write(chunk)) {
                await new Promise<void>((resolve) => writeStream.once('drain', resolve));
              }
              downloaded += chunk.byteLength;
              options.onProgress?.({
                downloadedBytes: downloaded,
                totalBytes,
                percent:
                  totalBytes && totalBytes > 0
                    ? Math.min(100, Math.round((downloaded / totalBytes) * 100))
                    : null,
              });
            }
          }
          await new Promise<void>((resolve, reject) => {
            writeStream.once('error', reject);
            writeStream.end(() => resolve());
          });
        } catch (err) {
          writeStream.destroy();
          throw err;
        }
      }

      // Extract executable from downloaded ZIP
      options.onStatus?.(`Extracting ${target.binaryFileName}…`);
      const zipBuf = fs.readFileSync(partZipPath);
      const extracted = extractFileFromZipBuffer(zipBuf, (name) => {
        const base = path.basename(name).toLowerCase();
        return base === target.binaryFileName.toLowerCase() || base === 'convex-local-backend';
      });
      fs.writeFileSync(tmpBinPath, extracted.data, { mode: 0o755 });
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpBinPath, 0o755);
      }
      fs.renameSync(tmpBinPath, finalBinPath);
      try {
        fs.rmSync(partZipPath, { force: true });
      } catch {
        // Ignore temp zip cleanup failure
      }
      return finalBinPath;
    } catch (err) {
      lastError = err;
      try {
        fs.rmSync(tmpBinPath, { force: true });
      } catch {
        // Ignore
      }
      // If ZIP extraction failed due to corrupt partial file, wipe .part before retry
      if (err instanceof Error && err.message.includes('Invalid ZIP')) {
        try {
          fs.rmSync(partZipPath, { force: true });
        } catch {
          // Ignore
        }
      }
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 1_000 * attempt));
      }
    }
  }

  throw new Error(
    `Failed to download convex-local-backend after ${maxRetries} attempts: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

/**
 * Builds the environment variables passed to Convex backend deployment / actions
 * (SITE_URL, trusted multi-origin list, Better Auth secret, Ed25519 Streams JWT signing key,
 * and synced invite records).
 */
export function buildConvexBackendEnv(input: {
  config: ServerConfig;
  secrets: ServerSecrets;
  bootstrapInviteCode?: string;
  trustedOrigins?: readonly string[];
}): Record<string, string> {
  const activeInvites = input.secrets.invites
    .filter((inv) => inv.used < inv.maxUses)
    .map((inv) => ({
      code: inv.code,
      maxUses: inv.maxUses,
      expiresAt: inv.expiresAt,
    }));

  const origins = new Set<string>([input.config.publicOrigin]);
  if (input.config.tailscaleOrigin) origins.add(input.config.tailscaleOrigin);
  for (const origin of input.trustedOrigins ?? []) {
    if (origin.trim()) origins.add(origin.trim());
  }

  return {
    SITE_URL: input.config.publicOrigin,
    LODYNEST_TRUSTED_ORIGINS: Array.from(origins).join(','),
    BETTER_AUTH_SECRET: input.secrets.betterAuthSecret,
    LODYNEST_STREAMS_JWT_PRIVATE_KEY_PEM: input.secrets.streamsJwtPrivateKeyPem,
    LODYNEST_REQUIRE_INVITE: '1',
    LODYNEST_SYNCED_INVITES_JSON: JSON.stringify(activeInvites),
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
  trustedOrigins?: readonly string[];
}): ManagedProcessSpec {
  const sqliteFile = path.join(input.paths.convexDataDir, 'convex_local_backend.sqlite3');
  const storageDir = path.join(input.paths.convexDataDir, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });
  const instanceName = input.secrets.convexInstanceName || 'lodynest';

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
      '--convex-origin',
      `http://127.0.0.1:${input.config.ports.convexRpcPort}`,
      '--convex-site',
      `http://127.0.0.1:${input.config.ports.convexHttpPort}`,
      '--instance-name',
      instanceName,
      '--instance-secret',
      input.secrets.convexInstanceSecret,
      '--local-storage',
      storageDir,
      '--disable-beacon',
      sqliteFile,
    ],
    cwd: input.paths.convexDataDir,
    env: buildConvexBackendEnv({
      config: input.config,
      secrets: input.secrets,
      bootstrapInviteCode: input.secrets.invites[0]?.code,
      trustedOrigins: input.trustedOrigins,
    }),
    autoRestart: true,
    maxRestarts: 10,
  };
}

/**
 * Generates the local Convex Admin Key deterministically from the server's
 * `convexInstanceName` + `convexInstanceSecret` using the backend's built-in `keygen` subcommand.
 */
export function generateConvexAdminKey(input: {
  binaryPath: string;
  instanceName?: string;
  instanceSecret: string;
}): string {
  const out = execFileSync(
    input.binaryPath,
    [
      'keygen',
      'admin-key',
      '--instance-name',
      input.instanceName || 'lodynest',
      '--instance-secret',
      input.instanceSecret,
    ],
    { encoding: 'utf8' }
  );
  const key = out.trim().split(/\r?\n/).pop()?.trim();
  if (!key) {
    throw new Error('Failed to generate Convex admin key from convex-local-backend');
  }
  return key;
}

function loopbackHttpRequest(options: {
  port: number;
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: {
          ...(options.body
            ? {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(options.body)),
              }
            : {}),
          ...options.headers,
        },
        timeout: options.timeoutMs ?? 5_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        );
      }
    );
    req.on('timeout', () => req.destroy(new Error('Convex loopback request timed out')));
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

/**
 * Waits for the local `convex-local-backend` RPC port to become healthy and syncs
 * required runtime environment variables (`SITE_URL`, `LODYNEST_TRUSTED_ORIGINS`,
 * `BETTER_AUTH_SECRET`, Ed25519 JWT signing key, invite records) into Convex's SQLite store.
 */
export async function syncConvexEnvironmentVariables(input: {
  convexRpcPort: number;
  adminKey: string;
  env: Record<string, string>;
  timeoutMs?: number;
}): Promise<void> {
  const deadline = Date.now() + (input.timeoutMs ?? 20_000);
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const probe = await loopbackHttpRequest({
        port: input.convexRpcPort,
        method: 'GET',
        path: '/version',
        timeoutMs: 1_500,
      });
      if (probe.status >= 200 && probe.status < 300) {
        ready = true;
        break;
      }
    } catch {
      // Backend still starting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) {
    throw new Error(`convex-local-backend did not respond on 127.0.0.1:${input.convexRpcPort}`);
  }

  const changes = Object.entries(input.env).map(([name, value]) => ({ name, value }));
  const res = await loopbackHttpRequest({
    port: input.convexRpcPort,
    method: 'POST',
    path: '/api/v1/update_environment_variables',
    headers: {
      Authorization: `Convex ${input.adminKey}`,
    },
    body: JSON.stringify({ changes }),
    timeoutMs: 10_000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(
      `Failed to sync Convex environment variables (HTTP ${res.status}): ${res.body}`
    );
  }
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
