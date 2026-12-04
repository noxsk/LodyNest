import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { CloudProfile } from './profiles.ts';

export interface HeadlessCliAuthRecord {
  profileId: string;
  origin: string;
  token: string;
  keyId: string;
  userId?: string;
  email?: string;
  workspaceId?: string;
  machineId?: string;
  createdAt: string;
}

interface PinnedJsonResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  cookies: string[];
  body: Record<string, unknown>;
}

function getProfileOrigin(profile: CloudProfile): string {
  return profile.preferTailscale && profile.tailscaleOrigin
    ? profile.tailscaleOrigin
    : profile.publicOrigin;
}

export function getHeadlessAuthRecordPath(profile: CloudProfile): string {
  return path.join(path.dirname(profile.dataDir), 'cli-auth.json');
}

export function readHeadlessAuthRecord(profile: CloudProfile): HeadlessCliAuthRecord | null {
  const filePath = getHeadlessAuthRecordPath(profile);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as HeadlessCliAuthRecord;
  } catch {
    return null;
  }
}

function writeHeadlessAuthRecord(profile: CloudProfile, record: HeadlessCliAuthRecord): void {
  const filePath = getHeadlessAuthRecordPath(profile);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function extractCookiePairs(setCookieHeader: string | string[] | undefined): string[] {
  if (!setCookieHeader) return [];
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list
    .map((entry) => entry.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.includes('='));
}

/**
 * Performs a strictly verified HTTPS JSON request against a LodyNest server
 * pinned to the profile's Private Root CA (`ca.pem`), requiring zero browser or OS keychain.
 */
export function pinnedHttpsJsonRequest(input: {
  origin: string;
  caCertPem: string;
  pathname: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}): Promise<PinnedJsonResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(input.pathname, input.origin);
    const payload = input.body !== undefined ? JSON.stringify(input.body) : undefined;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(payload !== undefined
        ? {
            'Content-Type': 'application/json',
            'Content-Length': String(Buffer.byteLength(payload)),
          }
        : {}),
      ...input.headers,
    };

    const req = https.request(
      {
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: input.method ?? (payload !== undefined ? 'POST' : 'GET'),
        headers,
        ca: input.caCertPem,
        rejectUnauthorized: true,
        timeout: input.timeoutMs ?? 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: Record<string, unknown> = {};
          try {
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            parsed = { raw: text };
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers as Record<string, string | string[] | undefined>,
            cookies: extractCookiePairs(res.headers['set-cookie']),
            body: parsed,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`HTTPS request to ${url.toString()} timed out`));
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/**
 * 100% Headless (no-display / SSH / container) authentication flow:
 * 1. Signs in (or registers with an invite code) over SPKI-pinned HTTPS using email + password.
 * 2. Exchanges the Better Auth session cookie for a durable CLI API key (`/api/cli/api-key/create`).
 * 3. Persists the key under `<profileDir>/cli-auth.json` (`0600`) for unattended daemon runs.
 */
export async function headlessPasswordLogin(input: {
  profile: CloudProfile;
  email: string;
  password: string;
  inviteCode?: string;
  displayName?: string;
  machineName?: string;
}): Promise<HeadlessCliAuthRecord> {
  const origin = getProfileOrigin(input.profile);
  const caCertPem = fs.readFileSync(input.profile.caCertPath, 'utf8');
  const email = input.email.trim();
  const isSignUp = Boolean(input.inviteCode?.trim());

  const authRes = await pinnedHttpsJsonRequest({
    origin,
    caCertPem,
    pathname: isSignUp ? '/api/auth/sign-up/email' : '/api/auth/sign-in/email',
    method: 'POST',
    headers: isSignUp
      ? { 'x-lodynest-invite-code': input.inviteCode!.trim() }
      : undefined,
    body: isSignUp
      ? {
          name: input.displayName?.trim() || email.split('@')[0] || 'User',
          email,
          password: input.password,
        }
      : {
          email,
          password: input.password,
          rememberMe: true,
        },
  });

  if (authRes.status < 200 || authRes.status >= 300) {
    const errMsg =
      (typeof authRes.body.message === 'string' && authRes.body.message) ||
      (typeof authRes.body.error === 'string' && authRes.body.error) ||
      `Authentication failed with HTTP ${authRes.status}`;
    throw new Error(errMsg);
  }

  const cookieHeader = authRes.cookies.join('; ');
  const sessionToken =
    typeof authRes.body.token === 'string' ? authRes.body.token : undefined;
  const authHeaders: Record<string, string> = {};
  if (cookieHeader) authHeaders.Cookie = cookieHeader;
  if (sessionToken) authHeaders.Authorization = `Bearer ${sessionToken}`;

  const keyRes = await pinnedHttpsJsonRequest({
    origin,
    caCertPem,
    pathname: '/api/cli/api-key/create',
    method: 'POST',
    headers: authHeaders,
    body: {
      source: 'manual',
      note: `Headless CLI (${input.machineName?.trim() || os.hostname()})`,
    },
  });

  if (keyRes.status < 200 || keyRes.status >= 300 || typeof keyRes.body.token !== 'string') {
    const errMsg =
      (typeof keyRes.body.error === 'string' && keyRes.body.error) ||
      `Failed to mint CLI API key (HTTP ${keyRes.status})`;
    throw new Error(errMsg);
  }

  const userObj = (authRes.body.user as { id?: string; email?: string } | undefined) ?? {};
  const record: HeadlessCliAuthRecord = {
    profileId: input.profile.id,
    origin,
    token: keyRes.body.token,
    keyId: typeof keyRes.body.keyId === 'string' ? keyRes.body.keyId : `key_${Date.now()}`,
    ...(userObj.id ? { userId: userObj.id } : {}),
    email: userObj.email ?? email,
    createdAt: new Date().toISOString(),
  };
  writeHeadlessAuthRecord(input.profile, record);
  return record;
}

/**
 * 100% Headless one-command remote machine pairing via a one-time pairing token
 * (`POST /api/cli/machine-pairing/exchange`) — zero browser and zero password needed on the remote box.
 */
export async function headlessPairWithToken(input: {
  profile: CloudProfile;
  pairingToken: string;
  machineId?: string;
  machineName?: string;
}): Promise<HeadlessCliAuthRecord> {
  const origin = getProfileOrigin(input.profile);
  const caCertPem = fs.readFileSync(input.profile.caCertPath, 'utf8');
  const machineId = input.machineId?.trim() || `mach_${crypto.randomBytes(8).toString('hex')}`;
  const machineName = input.machineName?.trim() || os.hostname();

  const res = await pinnedHttpsJsonRequest({
    origin,
    caCertPem,
    pathname: '/api/cli/machine-pairing/exchange',
    method: 'POST',
    body: {
      token: input.pairingToken.trim(),
      machineId,
      machineName,
    },
  });

  if (res.status < 200 || res.status >= 300 || typeof res.body.token !== 'string') {
    const errMsg =
      (typeof res.body.error === 'string' && res.body.error) ||
      `Machine pairing exchange failed (HTTP ${res.status})`;
    throw new Error(errMsg);
  }

  const record: HeadlessCliAuthRecord = {
    profileId: input.profile.id,
    origin,
    token: res.body.token,
    keyId: typeof res.body.keyId === 'string' ? res.body.keyId : `key_${Date.now()}`,
    ...(typeof res.body.userId === 'string' ? { userId: res.body.userId } : {}),
    ...(typeof res.body.workspaceId === 'string' ? { workspaceId: res.body.workspaceId } : {}),
    machineId,
    createdAt: new Date().toISOString(),
  };
  writeHeadlessAuthRecord(input.profile, record);
  return record;
}
