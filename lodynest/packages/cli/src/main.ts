import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createBlobEdgeHandler } from '../../blob-edge/src/index.ts';
import {
  buildConvexBackendProcessSpec,
  buildIrohRelayProcessSpec,
  createConvexHttpForwarder,
  createConvexSessionVerifier,
  createInvite,
  initServerState,
  loadServerState,
  ManagedProcessSupervisor,
  probeLocalTailscale,
  resolveConvexBackendBinaryPath,
  resolveConvexBackendTarget,
  startLodyNestGateway,
} from '../../server/src/index.ts';
import {
  createE2eeStreamAdmissionHook,
  createStreamsHttpHandler,
  SqliteDurableStreamsEngine,
} from '../../streams-gateway/src/index.ts';
import {
  buildDerperProcessSpec,
  generateTailscaleDerpMapSnippet,
  syncTailscaleLeafCert,
  TailscalePreviewProxy,
} from '../../tailscale-bridge/src/index.ts';
import {
  installUserDaemonUnit,
  renderClientDaemonLaunchdPlist,
  renderClientDaemonSystemdUnit,
  renderLocalDaemonLaunchdPlist,
  renderLocalDaemonSystemdUnit,
  renderServerLaunchdPlist,
  renderServerSystemdUnit,
} from './daemon-autostart.ts';
import {
  headlessPairWithToken,
  headlessPasswordLogin,
  readHeadlessAuthRecord,
} from './headless-auth.ts';
import {
  buildLocalModeCliEnv,
  buildUpstreamCliEnv,
  connectProfileFromBootstrapUri,
  detectHeadlessEnvironment,
  getActiveProfile,
  readProfilesStore,
  removeProfile,
  selectActiveProfile,
  setClientMode,
} from './profiles.ts';

declare const __LODYNEST_VERSION__: string | undefined;
declare const __LODYNEST_GIT_SHA__: string | undefined;

function detectSeaRuntime(): boolean {
  try {
    // In Node 24/26 SEA CJS builds, `process.mainModule` / `require('node:sea')` is available.
    const sea =
      typeof require === 'function'
        ? (require('node:sea') as { isSea?: () => boolean })
        : undefined;
    return typeof sea?.isSea === 'function' ? sea.isSea() : false;
  } catch {
    return false;
  }
}

function resolveCliSourceDir(): string {
  // CJS bundle (e.g. Node 26 SEA) exposes `__dirname` or runs from `process.execPath`.
  if (typeof __dirname === 'string' && __dirname.length > 0 && !detectSeaRuntime()) {
    return __dirname;
  }
  try {
    const metaUrl = import.meta?.url;
    if (typeof metaUrl === 'string' && metaUrl.startsWith('file:')) {
      return path.dirname(fileURLToPath(metaUrl));
    }
  } catch {
    // Fall through to SEA executable directory.
  }
  return path.dirname(process.execPath);
}

const RUNNING_AS_SEA = detectSeaRuntime();
const CLI_SOURCE_DIR = resolveCliSourceDir();

function resolveDaemonInvocation(): { cliEntryPath: string; standaloneBinary: boolean } {
  if (RUNNING_AS_SEA) {
    return { cliEntryPath: process.execPath, standaloneBinary: true };
  }
  return {
    cliEntryPath: path.resolve(CLI_SOURCE_DIR, '../bin/lodynest.mjs'),
    standaloneBinary: false,
  };
}

export function resolveDefaultWebDistDir(options: {
  explicitDir?: string;
  env?: NodeJS.ProcessEnv;
  cliSourceDir?: string;
  execDir?: string;
} = {}): string | undefined {
  const explicit = options.explicitDir?.trim();
  if (explicit) return path.resolve(explicit);

  const env = options.env ?? process.env;
  const fromEnv = env.LODYNEST_WEB_DIST?.trim();
  if (fromEnv) return path.resolve(fromEnv);

  const cliDir = options.cliSourceDir ?? CLI_SOURCE_DIR;
  const execDir = options.execDir ?? path.dirname(process.execPath);
  const candidates = [
    path.resolve(execDir, 'web-dist'),
    path.resolve(execDir, '../web-dist'),
    path.resolve(cliDir, '../../../web-dist'),
    path.resolve(cliDir, '../../../apps/web/dist'),
    path.resolve(cliDir, '../web-dist'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return undefined;
}

export function resolveVendorCliEntry(options: {
  isCloud: boolean;
  env?: NodeJS.ProcessEnv;
  cliSourceDir?: string;
  execDir?: string;
}): string {
  const env = options.env ?? process.env;
  if (options.isCloud) {
    const envPath = env.LODYNEST_UPSTREAM_CLI_ENTRY?.trim();
    if (envPath) return envPath;
  } else {
    const envPath = env.LODYNEST_UPSTREAM_LOCAL_CLI_ENTRY?.trim();
    if (envPath) return envPath;
  }

  const cliDir = options.cliSourceDir ?? CLI_SOURCE_DIR;
  const execDir = options.execDir ?? path.dirname(process.execPath);
  const relCandidates = options.isCloud
    ? [
        path.resolve(cliDir, '../vendor-cli/index.js'),
        path.resolve(execDir, 'vendor-cli/index.js'),
        path.resolve(execDir, '../vendor-cli/index.js'),
      ]
    : [
        path.resolve(cliDir, '../vendor-cli/local/index.js'),
        path.resolve(execDir, 'vendor-cli/local/index.js'),
        path.resolve(execDir, '../vendor-cli/local/index.js'),
        path.resolve(cliDir, '../vendor-cli/index.js'),
        path.resolve(execDir, 'vendor-cli/index.js'),
      ];

  for (const candidate of relCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return relCandidates[0]!;
}

export function resolveCliVersion(): string {
  if (typeof __LODYNEST_VERSION__ === 'string' && __LODYNEST_VERSION__.length > 0) {
    const sha =
      typeof __LODYNEST_GIT_SHA__ === 'string' && __LODYNEST_GIT_SHA__.length > 0
        ? ` (${__LODYNEST_GIT_SHA__})`
        : '';
    return `${__LODYNEST_VERSION__}${sha}`;
  }
  const execDir = path.dirname(process.execPath);
  const infoCandidates = [
    path.resolve(CLI_SOURCE_DIR, '../../../BUILD_INFO.json'),
    path.resolve(execDir, 'BUILD_INFO.json'),
    path.resolve(execDir, '../BUILD_INFO.json'),
  ];
  for (const file of infoCandidates) {
    if (fs.existsSync(file)) {
      try {
        const info = JSON.parse(fs.readFileSync(file, 'utf8')) as {
          version?: string;
          gitSha?: string;
        };
        if (info.version) {
          return info.gitSha ? `${info.version} (${info.gitSha})` : info.version;
        }
      } catch {
        // Ignore malformed metadata
      }
    }
  }
  const pkgCandidates = [
    path.resolve(CLI_SOURCE_DIR, '../../../package.json'),
    path.resolve(CLI_SOURCE_DIR, '../package.json'),
  ];
  for (const file of pkgCandidates) {
    if (fs.existsSync(file)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: string };
        if (pkg.version) return pkg.version;
      } catch {
        // Ignore malformed package.json
      }
    }
  }
  return '0.1.0';
}

function parseFlags(args: readonly string[]): {
  flags: Record<string, string | boolean>;
  positionals: string[];
} {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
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

async function readStdinSecret(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

async function promptLine(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await new Promise<string>((resolve) => rl.question(question, resolve));
  } finally {
    rl.close();
  }
}

function printHelp(): void {
  console.log(`LodyNest — Self-hosted cloud hub & upstream-compatible CLI wrapper for Lody

Server commands (run on your public VPS / hub):
  lodynest server init --public-ip <ip> [--port 8443] [--domain <host>] [--name <label>] [--data-dir <dir>] [--force]
  lodynest server start [--data-dir <dir>] [--port <port>] [--web-dist <dir>] [--enable-derp]
  lodynest server status [--data-dir <dir>]
  lodynest server bootstrap [--data-dir <dir>]
  lodynest server invite create [--uses 1] [--ttl-hours 24] [--data-dir <dir>]
  lodynest server tailscale sync-certs [--data-dir <dir>]
  lodynest server derp config [--data-dir <dir>] [--derp-port 3443] [--stun-port 3478]
  lodynest server daemon template --platform <systemd|launchd> [--data-dir <dir>] [--enable-derp]

Client & headless commands (GUI, SSH/headless, or serverless local machines):
  lodynest cloud mode <local|cloud> [--profile <id>]
  lodynest cloud connect <bootstrap-uri> [--name <label>] [--prefer-tailscale]
  lodynest cloud login --email <email> [--password <pw> | --password-stdin] [--invite-code <code>] [--name <display>]
  lodynest cloud pair --token <pairing-token> [--machine-name <name>]
  lodynest cloud list
  lodynest cloud use <profile>
  lodynest cloud status
  lodynest cloud remove <profile>
  lodynest cloud env [--local] [--headless]
  lodynest cloud daemon template [--local] [--platform <systemd|launchd>] [--headless] [--install]

Upstream Lody commands (100% pass-through in active cloud OR serverless local mode):
  lodynest [--local] [--headless] <start|login|logout|daemon|session|machine|e2ee|...> [args...]
`);
}

async function handleServerCommand(args: readonly string[]): Promise<void> {
  const sub = args[0];
  const { flags } = parseFlags(args.slice(1));
  const dataDir = getStringFlag(flags, 'data-dir');

  if (sub === 'init') {
    const publicIp = getStringFlag(flags, 'public-ip');
    if (!publicIp) {
      throw new Error('Missing required flag: --public-ip <ip>');
    }
    const portStr = getStringFlag(flags, 'port');
    const port = portStr ? Number(portStr) : 8443;
    const result = initServerState({
      dataDir,
      publicIp,
      port,
      domain: getStringFlag(flags, 'domain'),
      tailscaleIp: getStringFlag(flags, 'tailscale-ip'),
      name: getStringFlag(flags, 'name'),
      adminEmail: getStringFlag(flags, 'admin-email'),
      adminPassword: getStringFlag(flags, 'admin-password'),
      force: flags.force === true,
    });

    console.log(`LodyNest server initialized at ${result.paths.root}`);
    console.log(`  Public Origin:    ${result.config.publicOrigin}`);
    if (result.config.tailscaleOrigin) {
      console.log(`  Tailscale Origin: ${result.config.tailscaleOrigin}`);
    }
    console.log(`  Root CA SPKI:     ${result.caFingerprint.humanCode}`);
    console.log(`  Admin Email:      ${result.adminEmail}`);
    if (result.generatedAdminPassword) {
      console.log(`  Admin Password:   ${result.generatedAdminPassword}`);
    }
    console.log(`  Initial Invite:   ${result.initialInviteCode}`);
    console.log(`\nBootstrap URI (paste on client machines via "lodynest cloud connect"):`);
    console.log(`  ${result.bootstrapUri}`);
    return;
  }

  if (sub === 'bootstrap') {
    const state = loadServerState(dataDir);
    console.log(`Server:        ${state.config.name}`);
    console.log(`Public Origin: ${state.config.publicOrigin}`);
    if (state.config.tailscaleOrigin) {
      console.log(`Tailscale:     ${state.config.tailscaleOrigin}`);
    }
    console.log(`Root CA SPKI:  ${state.caFingerprint.humanCode}`);
    console.log(`Bootstrap URI: ${state.bootstrapUri}`);
    console.log(`Browser Trust: ${state.config.publicOrigin}/bootstrap`);
    return;
  }

  if (sub === 'status') {
    const state = loadServerState(dataDir);
    const ts = probeLocalTailscale();
    console.log(
      JSON.stringify(
        {
          dataDir: state.paths.root,
          name: state.config.name,
          publicOrigin: state.config.publicOrigin,
          tailscaleOrigin: state.config.tailscaleOrigin ?? null,
          caFingerprint: state.caFingerprint.humanCode,
          ports: state.config.ports,
          tailscale: ts,
        },
        null,
        2
      )
    );
    return;
  }

  if (sub === 'invite' && args[1] === 'create') {
    const inviteFlags = parseFlags(args.slice(2)).flags;
    const maxUses = getStringFlag(inviteFlags, 'uses')
      ? Number(getStringFlag(inviteFlags, 'uses'))
      : 1;
    const ttlHours = getStringFlag(inviteFlags, 'ttl-hours')
      ? Number(getStringFlag(inviteFlags, 'ttl-hours'))
      : 24;
    const record = createInvite({
      dataDir: getStringFlag(inviteFlags, 'data-dir'),
      maxUses,
      ttlHours,
    });
    console.log(`Created invite code: ${record.code}`);
    console.log(`  Max uses: ${record.maxUses}`);
    console.log(`  Expires:  ${record.expiresAt ?? 'never'}`);
    return;
  }

  if (sub === 'tailscale' && args[1] === 'sync-certs') {
    const tsFlags = parseFlags(args.slice(2)).flags;
    const syncRes = syncTailscaleLeafCert({ dataDir: getStringFlag(tsFlags, 'data-dir') });
    console.log(JSON.stringify(syncRes, null, 2));
    return;
  }

  if (sub === 'derp' && args[1] === 'config') {
    const derpFlags = parseFlags(args.slice(2)).flags;
    const state = loadServerState(getStringFlag(derpFlags, 'data-dir'));
    const derpPort = getStringFlag(derpFlags, 'derp-port')
      ? Number(getStringFlag(derpFlags, 'derp-port'))
      : 3443;
    const stunPort = getStringFlag(derpFlags, 'stun-port')
      ? Number(getStringFlag(derpFlags, 'stun-port'))
      : 3478;
    const snippet = generateTailscaleDerpMapSnippet({
      publicIp: state.config.publicHost,
      derpPort,
      stunPort,
      leafCertSha256Hex: state.caFingerprint.hex,
    });
    console.log(JSON.stringify(snippet, null, 2));
    return;
  }

  if (sub === 'daemon' && args[1] === 'template') {
    const dFlags = parseFlags(args.slice(2)).flags;
    const platform =
      getStringFlag(dFlags, 'platform') ?? (process.platform === 'darwin' ? 'launchd' : 'systemd');
    const state = loadServerState(getStringFlag(dFlags, 'data-dir'));
    const { cliEntryPath, standaloneBinary } = resolveDaemonInvocation();
    if (platform === 'launchd') {
      console.log(
        renderServerLaunchdPlist({
          cliEntryPath,
          standaloneBinary,
          dataDir: state.paths.root,
          enableDerp: dFlags['enable-derp'] === true,
        })
      );
    } else {
      console.log(
        renderServerSystemdUnit({
          cliEntryPath,
          standaloneBinary,
          dataDir: state.paths.root,
          enableDerp: dFlags['enable-derp'] === true,
          user: getStringFlag(dFlags, 'user'),
        })
      );
    }
    return;
  }

  if (sub === 'start') {
    const syncRes = syncTailscaleLeafCert({ dataDir });
    const state = loadServerState(dataDir);
    const overridePort = getStringFlag(flags, 'port');
    const webDistDir = resolveDefaultWebDistDir({
      explicitDir: getStringFlag(flags, 'web-dist'),
    });
    const supervisor = new ManagedProcessSupervisor();

    const convexBinary = resolveConvexBackendBinaryPath(state.paths);
    if (convexBinary) {
      supervisor.register(
        buildConvexBackendProcessSpec({
          binaryPath: convexBinary,
          paths: state.paths,
          config: state.config,
          secrets: state.secrets,
        })
      );
    }

    if (flags['enable-derp'] === true) {
      supervisor.register(
        buildDerperProcessSpec({
          publicIp: state.config.publicHost,
          certDir: state.paths.certsDir,
        })
      );
    }

    if (state.config.irohEnabled) {
      supervisor.register(buildIrohRelayProcessSpec({ port: state.config.ports.irohRelayPort }));
    }

    supervisor.startAll();

    const streamsDbPath = path.join(state.paths.streamsDataDir, 'lodynest-streams.sqlite');
    const streamsEngine = new SqliteDurableStreamsEngine(streamsDbPath);
    const streamsHandler = createStreamsHttpHandler({
      engine: streamsEngine,
      jwtPublicKeyPem: state.secrets.streamsJwtPublicKeyPem,
      admissionHook: createE2eeStreamAdmissionHook(streamsEngine),
    });
    const blobEdgeHandler = createBlobEdgeHandler({
      blobsDir: state.paths.blobsDataDir,
      jwtPublicKeyPem: state.secrets.streamsJwtPublicKeyPem,
      verifySessionToken: createConvexSessionVerifier({
        convexHttpPort: state.config.ports.convexHttpPort,
      }),
      onMachinePairingClaim: createConvexHttpForwarder(state.config.ports.convexHttpPort),
    });
    const previewProxy = new TailscalePreviewProxy({
      jwtPublicKeyPem: state.secrets.streamsJwtPublicKeyPem,
    });
    const gateway = await startLodyNestGateway({
      config: state.config,
      caCertPem: state.caCertPem,
      leafKeyPem: state.leafKeyPem,
      fullchainPem: state.fullchainPem,
      caFingerprint: state.caFingerprint,
      bootstrapUri: state.bootstrapUri,
      listenPort: overridePort ? Number(overridePort) : state.config.ports.publicPort,
      upstreams: { webDistDir },
      streamsHandler,
      blobEdgeHandler,
      previewProxyHandler: previewProxy.handleHttp,
      previewProxyUpgrade: previewProxy.handleUpgrade,
      getRuntimeStatuses: () => supervisor.statuses(),
    });

    console.log(`LodyNest HTTPS gateway listening on ${gateway.origin}`);
    console.log(`  Trust page:    ${gateway.origin}/bootstrap`);
    console.log(`  Root CA SPKI:  ${state.caFingerprint.humanCode}`);
    console.log(`  Streams DB:    ${streamsDbPath}`);
    console.log(`  Blobs Dir:     ${state.paths.blobsDataDir}`);
    if (webDistDir) {
      console.log(`  Web SPA:       ${webDistDir}`);
    } else {
      console.log('  Web SPA:       not bundled (pass --web-dist <dir> or build web-dist/)');
    }
    if (syncRes.renewed) {
      console.log(`  Tailscale SAN: ${syncRes.reason}`);
    }
    if (!convexBinary) {
      const target = resolveConvexBackendTarget();
      console.log(
        `  Convex Binary: not found in ${path.join(state.paths.root, 'bin')}` +
          (target ? ` (download ${target.downloadUrl} or set LODYNEST_CONVEX_BINARY)` : '')
      );
    }

    const shutdown = async () => {
      console.log('\nShutting down LodyNest server...');
      await gateway.close();
      await supervisor.stopAll();
      streamsEngine.close();
      process.exit(0);
    };
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
    return;
  }

  printHelp();
  process.exitCode = 1;
}

async function handleCloudCommand(args: readonly string[]): Promise<void> {
  const sub = args[0];
  const { flags, positionals } = parseFlags(args.slice(1));
  const homeDir = getStringFlag(flags, 'home');

  if (sub === 'mode') {
    const modeArg = positionals[0];
    if (modeArg !== 'local' && modeArg !== 'cloud') {
      throw new Error('Usage: lodynest cloud mode <local|cloud> [--profile <id>]');
    }
    const updated = setClientMode(modeArg, {
      profileId: getStringFlag(flags, 'profile'),
      homeDir,
    });
    if (updated.mode === 'local') {
      console.log('Switched to Local (serverless) mode — no LodyNest server required.');
    } else {
      console.log(`Switched to Cloud mode (active profile: ${updated.activeProfileId}).`);
    }
    return;
  }

  if (sub === 'connect') {
    const uri = positionals[0];
    if (!uri) {
      throw new Error('Usage: lodynest cloud connect <bootstrap-uri> [--name <label>]');
    }
    const profile = await connectProfileFromBootstrapUri({
      bootstrapUri: uri,
      name: getStringFlag(flags, 'name'),
      homeDir,
      preferTailscale: flags['prefer-tailscale'] === true,
    });
    console.log(`Connected and pinned LodyNest server "${profile.name}" (${profile.id})`);
    console.log(`  Origin:       ${profile.publicOrigin}`);
    if (profile.tailscaleOrigin) {
      console.log(`  Tailscale:    ${profile.tailscaleOrigin}`);
    }
    console.log(`  Pinned CA:    ${profile.caFingerprintHuman}`);
    console.log(`  CA File:      ${profile.caCertPath}`);
    console.log(`  Data Dir:     ${profile.dataDir}`);
    if (detectHeadlessEnvironment({ explicitHeadless: flags.headless === true ? true : undefined })) {
      console.log(
        `\nHeadless environment detected — sign in without a browser via:\n` +
          `  lodynest cloud login --email <you@example.local> --password-stdin\n` +
          `  or: lodynest cloud pair --token <pairing-token>`
      );
    }
    return;
  }

  if (sub === 'login') {
    const active = getActiveProfile(homeDir);
    if (!active) {
      throw new Error(
        'No active cloud profile. Connect to a LodyNest server first ("lodynest cloud connect <uri>") or use Local mode without login.'
      );
    }
    const email = getStringFlag(flags, 'email') || (await promptLine('Email: '));
    let password = getStringFlag(flags, 'password');
    if (flags['password-stdin'] === true) {
      password = await readStdinSecret();
    } else if (!password) {
      password = await promptLine('Password: ');
    }
    if (!email.trim() || !password) {
      throw new Error('Email and password are required for headless login.');
    }
    const record = await headlessPasswordLogin({
      profile: active,
      email,
      password,
      inviteCode: getStringFlag(flags, 'invite-code'),
      displayName: getStringFlag(flags, 'name'),
      machineName: getStringFlag(flags, 'machine-name'),
    });
    console.log(`Authenticated headlessly to "${active.name}" (${record.origin})`);
    console.log(`  Email:      ${record.email ?? email}`);
    console.log(`  CLI Key ID: ${record.keyId}`);
    return;
  }

  if (sub === 'pair') {
    const active = getActiveProfile(homeDir);
    if (!active) {
      throw new Error('No active cloud profile. Connect first via "lodynest cloud connect <uri>".');
    }
    const pairingToken = getStringFlag(flags, 'token') || positionals[0];
    if (!pairingToken) {
      throw new Error('Usage: lodynest cloud pair --token <pairing-token> [--machine-name <name>]');
    }
    const record = await headlessPairWithToken({
      profile: active,
      pairingToken,
      machineId: getStringFlag(flags, 'machine-id'),
      machineName: getStringFlag(flags, 'machine-name'),
    });
    console.log(`Paired headless machine "${record.machineId}" with "${active.name}"`);
    console.log(`  Workspace:  ${record.workspaceId ?? 'default'}`);
    console.log(`  CLI Key ID: ${record.keyId}`);
    return;
  }

  if (sub === 'list') {
    const store = readProfilesStore(homeDir);
    const localMarker = store.mode === 'local' ? '*' : ' ';
    console.log(`${localMarker} local\t(serverless local mode)`);
    for (const p of store.profiles) {
      const marker = store.mode === 'cloud' && p.id === store.activeProfileId ? '*' : ' ';
      console.log(`${marker} ${p.id}\t${p.publicOrigin}\tSPKI:${p.caFingerprintHuman}`);
    }
    return;
  }

  if (sub === 'use') {
    const target = positionals[0];
    if (!target) throw new Error('Usage: lodynest cloud use <profile|local>');
    if (target === 'local') {
      setClientMode('local', { homeDir });
      console.log('Switched to Local (serverless) mode.');
      return;
    }
    const profile = selectActiveProfile(target, homeDir);
    console.log(`Switched active profile to "${profile.id}" (${profile.publicOrigin})`);
    return;
  }

  if (sub === 'remove') {
    const target = positionals[0];
    if (!target) throw new Error('Usage: lodynest cloud remove <profile>');
    const ok = removeProfile(target, homeDir);
    if (!ok) throw new Error(`Profile "${target}" not found.`);
    console.log(`Removed profile "${target}".`);
    return;
  }

  if (sub === 'status') {
    const store = readProfilesStore(homeDir);
    const active = getActiveProfile(homeDir);
    const authRecord = active ? readHeadlessAuthRecord(active) : null;
    console.log(
      JSON.stringify(
        {
          mode: store.mode,
          headlessDetected: detectHeadlessEnvironment(),
          activeProfile: active,
          headlessAuthenticated: Boolean(authRecord),
          savedProfilesCount: store.profiles.length,
        },
        null,
        2
      )
    );
    return;
  }

  if (sub === 'daemon' && args[1] === 'template') {
    const dFlags = parseFlags(args.slice(2)).flags;
    const dHome = getStringFlag(dFlags, 'home');
    const forceLocal = dFlags.local === true;
    const active = forceLocal ? null : getActiveProfile(dHome);
    const platform =
      (getStringFlag(dFlags, 'platform') as 'systemd' | 'launchd' | undefined) ??
      (process.platform === 'darwin' ? 'launchd' : 'systemd');
    const { cliEntryPath, standaloneBinary } = resolveDaemonInvocation();
    const headless = dFlags.headless === true ? true : true;

    let content: string;
    let filename: string;
    if (active) {
      content =
        platform === 'launchd'
          ? renderClientDaemonLaunchdPlist({
              profile: active,
              cliEntryPath,
              standaloneBinary,
              headless,
            })
          : renderClientDaemonSystemdUnit({
              profile: active,
              cliEntryPath,
              standaloneBinary,
              headless,
            });
      filename =
        platform === 'launchd'
          ? `org.lodynest.client.${active.id}.plist`
          : `lodynest-client-${active.id}.service`;
    } else {
      content =
        platform === 'launchd'
          ? renderLocalDaemonLaunchdPlist({
              homeDir: dHome,
              cliEntryPath,
              standaloneBinary,
              headless,
            })
          : renderLocalDaemonSystemdUnit({
              homeDir: dHome,
              cliEntryPath,
              standaloneBinary,
              headless,
            });
      filename =
        platform === 'launchd' ? 'org.lodynest.client.local.plist' : 'lodynest-client-local.service';
    }

    if (dFlags.install === true) {
      const installedPath = installUserDaemonUnit({ platform, filename, content });
      console.log(`Installed ${platform} daemon unit at ${installedPath}`);
    } else {
      console.log(content);
    }
    return;
  }

  if (sub === 'env') {
    const forceLocal = flags.local === true;
    const explicitHeadless = flags.headless === true ? true : undefined;
    const active = forceLocal ? null : getActiveProfile(homeDir);
    const env = active
      ? buildUpstreamCliEnv(active, {}, { headless: explicitHeadless })
      : buildLocalModeCliEnv({ homeDir, baseEnv: {}, headless: explicitHeadless });
    for (const [k, v] of Object.entries(env)) {
      if (v !== undefined) {
        console.log(`export ${k}=${JSON.stringify(v)}`);
      }
    }
    return;
  }

  printHelp();
  process.exitCode = 1;
}

async function forwardToUpstreamCli(
  rawArgs: readonly string[],
  options: { forceLocal: boolean; explicitHeadless?: boolean }
): Promise<void> {
  const active = options.forceLocal ? null : getActiveProfile();
  const isCloud = active !== null;

  const env = isCloud
    ? buildUpstreamCliEnv(active, process.env, { headless: options.explicitHeadless })
    : buildLocalModeCliEnv({ baseEnv: process.env, headless: options.explicitHeadless });

  // Inject stored headless CLI API token automatically when invoking `login` in headless cloud mode
  const forwardedArgs = [...rawArgs];
  if (isCloud && forwardedArgs[0] === 'login' && !forwardedArgs.includes('--auth')) {
    const savedAuth = readHeadlessAuthRecord(active);
    if (savedAuth?.token) {
      forwardedArgs.push('--auth', savedAuth.token);
    }
  }

  const upstreamEntry = resolveVendorCliEntry({ isCloud });

  let cmd: string;
  let spawnArgs: string[];
  if (fs.existsSync(upstreamEntry)) {
    cmd = RUNNING_AS_SEA ? 'node' : process.execPath;
    spawnArgs = [upstreamEntry, ...forwardedArgs];
  } else if (!isCloud) {
    // Serverless local fallback: allow delegating directly to globally installed `lody` binary
    cmd = 'lody';
    spawnArgs = forwardedArgs;
  } else {
    throw new Error(
      `Upstream Lody cloud CLI bundle not found at ${upstreamEntry}.\n` +
        `Build it with "npm run build:upstream-cli" or set LODYNEST_UPSTREAM_CLI_ENTRY.`
    );
  }

  const child = spawn(cmd, spawnArgs, {
    stdio: 'inherit',
    env,
  });

  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = code ?? 0;
      resolve();
    });
  });
}

export async function runCli(argv: readonly string[]): Promise<void> {
  if (argv[0] === '--version' || argv[0] === '-v' || argv[0] === 'version') {
    console.log(`lodynest ${resolveCliVersion()}`);
    return;
  }

  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    printHelp();
    return;
  }

  // Strip top-level mode/headless modifiers cleanly before routing
  let forceLocal = false;
  let explicitHeadless: boolean | undefined;
  const restArgs: string[] = [];
  let seenCommand = false;
  for (const arg of argv) {
    if (!seenCommand && arg === '--local') {
      forceLocal = true;
      continue;
    }
    if (!seenCommand && arg === '--headless') {
      explicitHeadless = true;
      continue;
    }
    seenCommand = true;
    restArgs.push(arg);
  }

  if (restArgs.length === 0) {
    printHelp();
    return;
  }

  const [command, ...rest] = restArgs;
  if (command === 'server') {
    await handleServerCommand(rest);
    return;
  }
  if (command === 'cloud') {
    await handleCloudCommand(rest);
    return;
  }
  await forwardToUpstreamCli(restArgs, { forceLocal, explicitHeadless });
}
