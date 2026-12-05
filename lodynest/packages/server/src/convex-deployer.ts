import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

function resolveCurrentModuleDir(): string | undefined {
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    return __dirname;
  }
  try {
    const metaUrl = import.meta?.url;
    if (typeof metaUrl === 'string' && metaUrl.startsWith('file:')) {
      return path.dirname(fileURLToPath(metaUrl));
    }
  } catch {
    // Ignore in CJS/SEA environments
  }
  return undefined;
}

export interface ConvexDeployBundleEnvelope {
  version: 1;
  bundleHash: string;
  builtAt?: string;
  moduleCount?: number;
  componentCount?: number;
  pushRequest: Record<string, unknown>;
}

export interface DeployConvexBundleOptions {
  convexRpcPort: number;
  convexHttpPort: number;
  adminKey: string;
  convexDataDir: string;
  bundlePath?: string;
  force?: boolean;
  onStatus?: (message: string) => void;
}

export interface DeployConvexBundleResult {
  deployed: boolean;
  skipped: boolean;
  bundlePath: string;
  bundleHash: string;
  moduleCount: number;
  componentCount: number;
}

const DEPLOYED_HASH_FILENAME = '.deployed-bundle-hash';

/**
 * Resolves the pre-compiled `convex-deploy-bundle.json.br` (or `.json`) across
 * Electron resources, standalone SEA distributions, portable tarballs, and repo checkouts.
 */
export function resolveConvexDeployBundlePath(options?: {
  explicitPath?: string;
  searchDirs?: readonly string[];
}): string | null {
  const envPath = process.env.LODYNEST_CONVEX_BUNDLE_PATH?.trim();
  const resourcesPath =
    typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0
      ? process.resourcesPath
      : undefined;
  const execDir = path.dirname(process.execPath);
  const moduleDir = resolveCurrentModuleDir();

  const candidates = [
    options?.explicitPath?.trim(),
    envPath,
    ...(options?.searchDirs ?? []).flatMap((dir) => [
      path.join(dir, 'convex-deploy-bundle.json.br'),
      path.join(dir, 'server/convex-deploy-bundle.json.br'),
      path.join(dir, 'convex-deploy-bundle.json'),
    ]),
    resourcesPath ? path.join(resourcesPath, 'server/convex-deploy-bundle.json.br') : undefined,
    resourcesPath ? path.join(resourcesPath, 'convex-deploy-bundle.json.br') : undefined,
    path.resolve(execDir, 'convex-deploy-bundle.json.br'),
    path.resolve(execDir, '../convex-deploy-bundle.json.br'),
    path.resolve(execDir, 'packages/convex-backend/dist/convex-deploy-bundle.json.br'),
    path.resolve(execDir, '../packages/convex-backend/dist/convex-deploy-bundle.json.br'),
    moduleDir
      ? path.resolve(moduleDir, '../../convex-backend/dist/convex-deploy-bundle.json.br')
      : undefined,
    moduleDir
      ? path.resolve(moduleDir, '../../../packages/convex-backend/dist/convex-deploy-bundle.json.br')
      : undefined,
    path.resolve(process.cwd(), 'packages/convex-backend/dist/convex-deploy-bundle.json.br'),
    path.resolve(process.cwd(), 'lodynest/packages/convex-backend/dist/convex-deploy-bundle.json.br'),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

export function loadConvexDeployBundle(bundlePath: string): ConvexDeployBundleEnvelope {
  const raw = fs.readFileSync(bundlePath);
  const text = bundlePath.endsWith('.br')
    ? zlib.brotliDecompressSync(raw).toString('utf8')
    : raw.toString('utf8');
  const parsed = JSON.parse(text) as Partial<ConvexDeployBundleEnvelope>;
  if (!parsed || typeof parsed !== 'object' || !parsed.pushRequest) {
    throw new Error(`Invalid Convex deploy bundle at ${bundlePath}`);
  }
  const bundleHash =
    typeof parsed.bundleHash === 'string' && parsed.bundleHash.length > 0
      ? parsed.bundleHash
      : crypto.createHash('sha256').update(JSON.stringify(parsed.pushRequest)).digest('hex');

  return {
    version: 1,
    bundleHash,
    builtAt: parsed.builtAt,
    moduleCount: parsed.moduleCount ?? 0,
    componentCount: parsed.componentCount ?? 0,
    pushRequest: parsed.pushRequest,
  };
}

function loopbackRequest(options: {
  port: number;
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  timeoutMs?: number;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const bodyBuf =
      options.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? Buffer.from(options.body, 'utf8')
          : options.body;

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: {
          ...(bodyBuf !== undefined ? { 'content-length': String(bodyBuf.byteLength) } : {}),
          ...options.headers,
        },
        timeout: options.timeoutMs ?? 60_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Convex loopback request ${options.path} timed out`));
    });
    req.on('error', reject);
    if (bodyBuf !== undefined) req.write(bodyBuf);
    req.end();
  });
}

async function isConvexBackendLiveDeployed(convexHttpPort: number): Promise<boolean> {
  try {
    const probe = await loopbackRequest({
      port: convexHttpPort,
      method: 'GET',
      path: '/api/cli/latest-version',
      timeoutMs: 3_000,
    });
    return probe.status === 200 && probe.body.includes('latestVersion');
  } catch {
    return false;
  }
}

/**
 * Automatically deploys the pre-compiled LodyNest Convex backend bundle into a running
 * loopback `convex-local-backend` using Convex's native `/api/deploy2/*` HTTP protocol.
 *
 * - Zero runtime dependency on `npm`, `pnpm`, `npx`, `esbuild`, or `typescript`.
 * - Content-addressed skip check (verifies both stored `.deployed-bundle-hash` AND live HTTP action).
 */
export async function deployConvexBundleIfNeeded(
  options: DeployConvexBundleOptions
): Promise<DeployConvexBundleResult> {
  const bundlePath = resolveConvexDeployBundlePath({ explicitPath: options.bundlePath });
  if (!bundlePath) {
    throw new Error(
      'Pre-compiled Convex deploy bundle (convex-deploy-bundle.json.br) not found. ' +
        'Build it via "npm run build:convex-bundle" or set LODYNEST_CONVEX_BUNDLE_PATH.'
    );
  }

  const envelope = loadConvexDeployBundle(bundlePath);
  const hashFilePath = path.join(options.convexDataDir, DEPLOYED_HASH_FILENAME);

  if (!options.force && fs.existsSync(hashFilePath)) {
    const existingHash = fs.readFileSync(hashFilePath, 'utf8').trim();
    if (existingHash === envelope.bundleHash && (await isConvexBackendLiveDeployed(options.convexHttpPort))) {
      return {
        deployed: false,
        skipped: true,
        bundlePath,
        bundleHash: envelope.bundleHash,
        moduleCount: envelope.moduleCount ?? 0,
        componentCount: envelope.componentCount ?? 0,
      };
    }
  }

  const authHeader = `Convex ${options.adminKey}`;
  const commonHeaders = {
    Authorization: authHeader,
    'Convex-Client': 'lodynest-deployer-1.0.0',
  };

  // 1. POST /api/deploy2/start_push (brotli-compressed JSON)
  options.onStatus?.('Deploying Convex functions to local SQLite backend…');
  const startPushBody = zlib.brotliCompressSync(
    Buffer.from(
      JSON.stringify({
        ...envelope.pushRequest,
        adminKey: options.adminKey,
        dryRun: false,
      }),
      'utf8'
    ),
    {
      params: {
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
      },
    }
  );

  const startRes = await loopbackRequest({
    port: options.convexRpcPort,
    method: 'POST',
    path: '/api/deploy2/start_push',
    headers: {
      ...commonHeaders,
      'Content-Type': 'application/json',
      'Content-Encoding': 'br',
    },
    body: startPushBody,
    timeoutMs: 120_000,
  });

  if (startRes.status < 200 || startRes.status >= 300) {
    throw new Error(
      `Convex start_push failed (HTTP ${startRes.status}): ${startRes.body.slice(0, 1000)}`
    );
  }

  const startPushResponse = JSON.parse(startRes.body) as {
    schemaChange?: unknown;
    [key: string]: unknown;
  };

  // 2. Poll POST /api/deploy2/wait_for_schema until complete
  options.onStatus?.('Validating Convex database schema & indexes…');
  const schemaDeadline = Date.now() + 90_000;
  let schemaComplete = false;
  while (Date.now() < schemaDeadline) {
    const waitRes = await loopbackRequest({
      port: options.convexRpcPort,
      method: 'POST',
      path: '/api/deploy2/wait_for_schema',
      headers: {
        ...commonHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        adminKey: options.adminKey,
        schemaChange: startPushResponse.schemaChange,
        timeoutMs: 10_000,
        dryRun: false,
      }),
      timeoutMs: 30_000,
    });
    if (waitRes.status < 200 || waitRes.status >= 300) {
      throw new Error(
        `Convex wait_for_schema failed (HTTP ${waitRes.status}): ${waitRes.body.slice(0, 1000)}`
      );
    }
    const statusObj = JSON.parse(waitRes.body) as { type?: string; error?: string };
    if (statusObj.type === 'complete') {
      schemaComplete = true;
      break;
    }
    if (statusObj.type === 'failed' || statusObj.type === 'raceDetected') {
      throw new Error(`Convex schema validation failed: ${waitRes.body.slice(0, 1000)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!schemaComplete) {
    throw new Error('Timed out waiting for Convex schema validation to complete');
  }

  // 3. POST /api/deploy2/finish_push (brotli-compressed JSON)
  options.onStatus?.('Finalizing Convex backend deployment…');
  const finishBody = zlib.brotliCompressSync(
    Buffer.from(
      JSON.stringify({
        adminKey: options.adminKey,
        startPush: startPushResponse,
        dryRun: false,
      }),
      'utf8'
    ),
    {
      params: {
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
      },
    }
  );

  const finishRes = await loopbackRequest({
    port: options.convexRpcPort,
    method: 'POST',
    path: '/api/deploy2/finish_push',
    headers: {
      ...commonHeaders,
      'Content-Type': 'application/json',
      'Content-Encoding': 'br',
    },
    body: finishBody,
    timeoutMs: 60_000,
  });

  if (finishRes.status < 200 || finishRes.status >= 300) {
    throw new Error(
      `Convex finish_push failed (HTTP ${finishRes.status}): ${finishRes.body.slice(0, 1000)}`
    );
  }

  fs.mkdirSync(options.convexDataDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(hashFilePath, `${envelope.bundleHash}\n`, 'utf8');

  return {
    deployed: true,
    skipped: false,
    bundlePath,
    bundleHash: envelope.bundleHash,
    moduleCount: envelope.moduleCount ?? 0,
    componentCount: envelope.componentCount ?? 0,
  };
}
