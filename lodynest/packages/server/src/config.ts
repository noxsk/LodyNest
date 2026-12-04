import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeCertSpkiFingerprint,
  encodeBootstrapUri,
  generatePrivateRootCa,
  generateServerLeafCert,
  type CaFingerprint,
} from '../../pki/src/index.ts';
import { probeLocalTailscale } from './tailscale.ts';

export interface ServerPortsConfig {
  publicPort: number;
  convexRpcPort: number;
  convexHttpPort: number;
  streamsPort: number;
  irohRelayPort: number;
}

export interface ServerConfig {
  version: 1;
  name: string;
  listenHost: string;
  publicHost: string;
  publicOrigin: string;
  tailscaleOrigin?: string;
  domain?: string;
  registrationMode: 'invite-only' | 'closed';
  ports: ServerPortsConfig;
  loroStreamsWsEnabled: boolean;
  irohEnabled: boolean;
  createdAt: string;
}

export interface InviteRecord {
  code: string;
  maxUses: number;
  used: number;
  createdAt: string;
  expiresAt: string | null;
}

export interface ServerSecrets {
  version: 1;
  convexInstanceSecret: string;
  betterAuthSecret: string;
  streamsJwtPrivateKeyPem: string;
  streamsJwtPublicKeyPem: string;
  admin: {
    email: string;
    passwordSaltHex: string;
    passwordHashHex: string;
    createdAt: string;
  };
  invites: InviteRecord[];
}

export interface ServerPaths {
  root: string;
  configPath: string;
  secretsPath: string;
  pkiDir: string;
  caCertPath: string;
  caKeyPath: string;
  leafCertPath: string;
  leafKeyPath: string;
  fullchainPath: string;
  runtimesDir: string;
  dataDir: string;
  convexDataDir: string;
  streamsDataDir: string;
  blobsDataDir: string;
}

export function resolveServerDataDir(explicitDir?: string): string {
  const configured = explicitDir?.trim() || process.env.LODYNEST_SERVER_DATA_DIR?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.join(os.homedir(), '.lodynest', 'server');
}

export function getServerPaths(rootDir: string): ServerPaths {
  const root = path.resolve(rootDir);
  const pkiDir = path.join(root, 'pki');
  const dataDir = path.join(root, 'data');
  return {
    root,
    configPath: path.join(root, 'config.json'),
    secretsPath: path.join(root, 'secrets.json'),
    pkiDir,
    caCertPath: path.join(pkiDir, 'ca.crt'),
    caKeyPath: path.join(pkiDir, 'ca.key'),
    leafCertPath: path.join(pkiDir, 'leaf.crt'),
    leafKeyPath: path.join(pkiDir, 'leaf.key'),
    fullchainPath: path.join(pkiDir, 'fullchain.pem'),
    runtimesDir: path.join(root, 'runtimes'),
    dataDir,
    convexDataDir: path.join(dataDir, 'convex'),
    streamsDataDir: path.join(dataDir, 'streams'),
    blobsDataDir: path.join(dataDir, 'blobs'),
  };
}

function hashPasswordScrypt(password: string): { saltHex: string; hashHex: string } {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64);
  return { saltHex: salt.toString('hex'), hashHex: derived.toString('hex') };
}

export function verifyPasswordScrypt(
  password: string,
  saltHex: string,
  expectedHashHex: string
): boolean {
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(expectedHashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function formatOrigin(host: string, port: number): string {
  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return port === 443 ? `https://${formattedHost}` : `https://${formattedHost}:${port}`;
}

export interface InitServerOptions {
  dataDir?: string;
  publicIp: string;
  port?: number;
  listenHost?: string;
  domain?: string;
  tailscaleIp?: string;
  name?: string;
  adminEmail?: string;
  adminPassword?: string;
  detectTailscale?: boolean;
  force?: boolean;
}

export interface InitServerResult {
  paths: ServerPaths;
  config: ServerConfig;
  caFingerprint: CaFingerprint;
  bootstrapUri: string;
  adminEmail: string;
  generatedAdminPassword?: string;
  initialInviteCode: string;
}

function writeSecretFile(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

export function generateInviteToken(): string {
  return `ln_inv_${crypto.randomBytes(18).toString('base64url')}`;
}

/**
 * Initializes a brand-new LodyNest server directory:
 * - Creates Private Root CA (10y) + Multi-SAN Leaf cert (365d)
 * - Generates Ed25519 JWT signing keys, Better Auth & Convex instance secrets
 * - Creates initial admin password hash + first private invite code
 */
export function initServerState(options: InitServerOptions): InitServerResult {
  const root = resolveServerDataDir(options.dataDir);
  const paths = getServerPaths(root);
  if (fs.existsSync(paths.configPath) && !options.force) {
    throw new Error(
      `LodyNest server is already initialized at ${paths.root}. Pass --force to reinitialize.`
    );
  }

  for (const dir of [
    paths.root,
    paths.pkiDir,
    paths.runtimesDir,
    paths.dataDir,
    paths.convexDataDir,
    paths.streamsDataDir,
    paths.blobsDataDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const port = options.port ?? 8443;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError(`Invalid port: ${port}`);
  }
  const publicIp = options.publicIp.trim();
  if (!publicIp) {
    throw new Error('publicIp is required');
  }
  const domain = options.domain?.trim().toLowerCase() || undefined;
  const tsProbe =
    options.detectTailscale !== false ? probeLocalTailscale() : { available: false, running: false };
  const tailscaleIp = options.tailscaleIp?.trim() || (tsProbe.running ? tsProbe.ipv4 : undefined);

  const publicHost = domain ?? publicIp;
  const publicOrigin = formatOrigin(publicHost, port);
  const tailscaleOrigin = tailscaleIp ? formatOrigin(tailscaleIp, port) : undefined;

  // 1. Generate Private Root CA + Multi-SAN Leaf
  const ca = generatePrivateRootCa({ commonName: `LodyNest Root CA (${publicHost})` });
  const sanIps = [publicIp, '127.0.0.1', ...(tailscaleIp ? [tailscaleIp] : [])];
  const sanDns = [
    ...(domain ? [domain] : []),
    ...(tsProbe.magicDnsName ? [tsProbe.magicDnsName] : []),
    'localhost',
  ];
  const leaf = generateServerLeafCert({
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    commonName: publicHost,
    ips: sanIps,
    dnsNames: sanDns,
  });

  writeSecretFile(paths.caKeyPath, ca.keyPem);
  fs.writeFileSync(paths.caCertPath, ca.certPem, 'utf8');
  writeSecretFile(paths.leafKeyPath, leaf.keyPem);
  fs.writeFileSync(paths.leafCertPath, leaf.certPem, 'utf8');
  fs.writeFileSync(paths.fullchainPath, leaf.fullchainPem, 'utf8');

  // 2. Generate internal secrets & JWT keypair
  const jwtPair = crypto.generateKeyPairSync('ed25519');
  const adminEmail = options.adminEmail?.trim() || 'admin@lodynest.local';
  const generatedAdminPassword = options.adminPassword?.trim()
    ? undefined
    : crypto.randomBytes(15).toString('base64url');
  const plainPassword = options.adminPassword?.trim() || generatedAdminPassword!;
  const hashed = hashPasswordScrypt(plainPassword);
  const initialInviteCode = generateInviteToken();
  const nowIso = new Date().toISOString();

  const secrets: ServerSecrets = {
    version: 1,
    convexInstanceSecret: crypto.randomBytes(32).toString('hex'),
    betterAuthSecret: crypto.randomBytes(32).toString('base64url'),
    streamsJwtPrivateKeyPem: jwtPair.privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString(),
    streamsJwtPublicKeyPem: jwtPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    admin: {
      email: adminEmail,
      passwordSaltHex: hashed.saltHex,
      passwordHashHex: hashed.hashHex,
      createdAt: nowIso,
    },
    invites: [
      {
        code: initialInviteCode,
        maxUses: 5,
        used: 0,
        createdAt: nowIso,
        expiresAt: null,
      },
    ],
  };
  writeSecretFile(paths.secretsPath, `${JSON.stringify(secrets, null, 2)}\n`);

  // 3. Persist server config
  const config: ServerConfig = {
    version: 1,
    name: options.name?.trim() || os.hostname() || 'lodynest',
    listenHost: options.listenHost?.trim() || '0.0.0.0',
    publicHost,
    publicOrigin,
    ...(tailscaleOrigin ? { tailscaleOrigin } : {}),
    ...(domain ? { domain } : {}),
    registrationMode: 'invite-only',
    ports: {
      publicPort: port,
      convexRpcPort: 3210,
      convexHttpPort: 3211,
      streamsPort: 3230,
      irohRelayPort: 3340,
    },
    loroStreamsWsEnabled: false,
    irohEnabled: false,
    createdAt: nowIso,
  };
  fs.writeFileSync(paths.configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

  const caFingerprint = computeCertSpkiFingerprint(ca.certPem);
  const bootstrapUri = encodeBootstrapUri({
    url: publicOrigin,
    caFingerprint,
    ...(tailscaleOrigin ? { tailscaleUrl: tailscaleOrigin } : {}),
    name: config.name,
  });

  return {
    paths,
    config,
    caFingerprint,
    bootstrapUri,
    adminEmail,
    ...(generatedAdminPassword ? { generatedAdminPassword } : {}),
    initialInviteCode,
  };
}

export function loadServerState(dataDir?: string): {
  paths: ServerPaths;
  config: ServerConfig;
  secrets: ServerSecrets;
  caCertPem: string;
  leafKeyPem: string;
  fullchainPem: string;
  caFingerprint: CaFingerprint;
  bootstrapUri: string;
} {
  const paths = getServerPaths(resolveServerDataDir(dataDir));
  if (!fs.existsSync(paths.configPath)) {
    throw new Error(
      `LodyNest server is not initialized at ${paths.root}. Run "lodynest server init" first.`
    );
  }
  const config = JSON.parse(fs.readFileSync(paths.configPath, 'utf8')) as ServerConfig;
  const secrets = JSON.parse(fs.readFileSync(paths.secretsPath, 'utf8')) as ServerSecrets;
  const caCertPem = fs.readFileSync(paths.caCertPath, 'utf8');
  const leafKeyPem = fs.readFileSync(paths.leafKeyPath, 'utf8');
  const fullchainPem = fs.readFileSync(paths.fullchainPath, 'utf8');
  const caFingerprint = computeCertSpkiFingerprint(caCertPem);
  const bootstrapUri = encodeBootstrapUri({
    url: config.publicOrigin,
    caFingerprint,
    ...(config.tailscaleOrigin ? { tailscaleUrl: config.tailscaleOrigin } : {}),
    name: config.name,
  });
  return {
    paths,
    config,
    secrets,
    caCertPem,
    leafKeyPem,
    fullchainPem,
    caFingerprint,
    bootstrapUri,
  };
}

export function createInvite(options: {
  dataDir?: string;
  maxUses?: number;
  ttlHours?: number;
}): InviteRecord {
  const loaded = loadServerState(options.dataDir);
  const now = Date.now();
  const record: InviteRecord = {
    code: generateInviteToken(),
    maxUses: options.maxUses ?? 1,
    used: 0,
    createdAt: new Date(now).toISOString(),
    expiresAt:
      options.ttlHours && options.ttlHours > 0
        ? new Date(now + options.ttlHours * 3600 * 1000).toISOString()
        : null,
  };
  loaded.secrets.invites.push(record);
  writeSecretFile(loaded.paths.secretsPath, `${JSON.stringify(loaded.secrets, null, 2)}\n`);
  return record;
}
