import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildLocalModeCliEnv,
  buildUpstreamCliEnv,
  resolveLocalModePaths,
  type CloudProfile,
} from './profiles.ts';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function systemdQuoteEnv(key: string, value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `Environment="${key}=${escaped}"`;
}

export interface ServerDaemonTemplateOptions {
  nodePath?: string;
  cliEntryPath: string;
  dataDir: string;
  enableDerp?: boolean;
  user?: string;
  logDir?: string;
}

export function renderServerSystemdUnit(options: ServerDaemonTemplateOptions): string {
  const nodePath = options.nodePath ?? '/usr/bin/node';
  const args = [options.cliEntryPath, 'server', 'start', '--data-dir', options.dataDir];
  if (options.enableDerp) args.push('--enable-derp');
  const execStart = [nodePath, ...args].map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ');

  return `[Unit]
Description=LodyNest Self-Hosted Cloud Hub for Lody
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
${options.user ? `User=${options.user}\n` : ''}ExecStart=${execStart}
Restart=always
RestartSec=3
NoNewPrivileges=true
LimitNOFILE=65536
${systemdQuoteEnv('LODYNEST_SERVER_DIR', options.dataDir)}

[Install]
WantedBy=multi-user.target
`;
}

export function renderServerLaunchdPlist(options: ServerDaemonTemplateOptions): string {
  const nodePath = options.nodePath ?? process.execPath;
  const logDir = options.logDir ?? path.join(options.dataDir, 'logs');
  const args = [nodePath, options.cliEntryPath, 'server', 'start', '--data-dir', options.dataDir];
  if (options.enableDerp) args.push('--enable-derp');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>org.lodynest.server</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${escapeXml(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>LODYNEST_SERVER_DIR</key>
    <string>${escapeXml(options.dataDir)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(logDir, 'server.stdout.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(logDir, 'server.stderr.log'))}</string>
</dict>
</plist>
`;
}

export interface ClientDaemonTemplateOptions {
  profile: CloudProfile;
  nodePath?: string;
  cliEntryPath: string;
  logDir?: string;
  headless?: boolean;
}

/**
 * Generates a Linux `systemd --user` service for a LodyNest-connected client daemon
 * with full `NODE_EXTRA_CA_CERTS`, isolated `LODY_DATA_DIR`, single-origin URLs,
 * and headless browser suppression (`BROWSER=none`, `LODY_HEADLESS=1`).
 */
export function renderClientDaemonSystemdUnit(options: ClientDaemonTemplateOptions): string {
  const nodePath = options.nodePath ?? '/usr/bin/node';
  const envMap = buildUpstreamCliEnv(options.profile, {}, { headless: options.headless ?? true });
  const envLines = Object.entries(envMap)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => systemdQuoteEnv(k, v!));

  const execStart = [nodePath, options.cliEntryPath, '--headless', 'daemon', 'start']
    .map((a) => (a.includes(' ') ? `"${a}"` : a))
    .join(' ');

  return `[Unit]
Description=LodyNest Cloud Client Daemon (${options.profile.name})
After=network-online.target

[Service]
Type=simple
ExecStart=${execStart}
Restart=always
RestartSec=3
${envLines.join('\n')}

[Install]
WantedBy=default.target
`;
}

/**
 * Generates a macOS LaunchAgent plist for a LodyNest-connected client daemon
 * with full `NODE_EXTRA_CA_CERTS`, isolated `LODY_DATA_DIR`, and single-origin cloud URLs.
 */
export function renderClientDaemonLaunchdPlist(options: ClientDaemonTemplateOptions): string {
  const nodePath = options.nodePath ?? process.execPath;
  const logDir = options.logDir ?? path.join(path.dirname(options.profile.dataDir), 'logs');
  const envMap = buildUpstreamCliEnv(options.profile, {}, { headless: options.headless ?? true });
  const envXml = Object.entries(envMap)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `    <key>${escapeXml(k)}</key>\n    <string>${escapeXml(v!)}</string>`)
    .join('\n');

  const label = `org.lodynest.client.${options.profile.id}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodePath)}</string>
    <string>${escapeXml(options.cliEntryPath)}</string>
    <string>--headless</string>
    <string>daemon</string>
    <string>start</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(logDir, 'daemon.stdout.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(logDir, 'daemon.stderr.log'))}</string>
</dict>
</plist>
`;
}

export interface LocalDaemonTemplateOptions {
  homeDir?: string;
  nodePath?: string;
  cliEntryPath: string;
  logDir?: string;
  headless?: boolean;
}

/**
 * Generates a Linux `systemd --user` service for a **serverless + headless** Local Lody daemon
 * (requires no LodyNest cloud server and no display).
 */
export function renderLocalDaemonSystemdUnit(options: LocalDaemonTemplateOptions): string {
  const nodePath = options.nodePath ?? '/usr/bin/node';
  const envMap = buildLocalModeCliEnv({
    homeDir: options.homeDir,
    baseEnv: {},
    headless: options.headless ?? true,
  });
  const envLines = Object.entries(envMap)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => systemdQuoteEnv(k, v!));

  const execStart = [nodePath, options.cliEntryPath, '--local', '--headless', 'daemon', 'start']
    .map((a) => (a.includes(' ') ? `"${a}"` : a))
    .join(' ');

  return `[Unit]
Description=LodyNest Local Serverless Client Daemon
After=network.target

[Service]
Type=simple
ExecStart=${execStart}
Restart=always
RestartSec=3
${envLines.join('\n')}

[Install]
WantedBy=default.target
`;
}

/**
 * Generates a macOS LaunchAgent plist for a **serverless** Local Lody daemon.
 */
export function renderLocalDaemonLaunchdPlist(options: LocalDaemonTemplateOptions): string {
  const nodePath = options.nodePath ?? process.execPath;
  const localPaths = resolveLocalModePaths(options.homeDir);
  const logDir = options.logDir ?? path.join(localPaths.rootDir, 'logs');
  const envMap = buildLocalModeCliEnv({
    homeDir: options.homeDir,
    baseEnv: {},
    headless: options.headless ?? true,
  });
  const envXml = Object.entries(envMap)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `    <key>${escapeXml(k)}</key>\n    <string>${escapeXml(v!)}</string>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>org.lodynest.client.local</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodePath)}</string>
    <string>${escapeXml(options.cliEntryPath)}</string>
    <string>--local</string>
    <string>--headless</string>
    <string>daemon</string>
    <string>start</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(logDir, 'daemon.stdout.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(logDir, 'daemon.stderr.log'))}</string>
</dict>
</plist>
`;
}

/**
 * Writes a generated systemd user unit or macOS LaunchAgent plist directly to its user autostart path.
 */
export function installUserDaemonUnit(input: {
  platform: 'systemd' | 'launchd';
  filename: string;
  content: string;
  userHomeDir?: string;
}): string {
  const baseHome = input.userHomeDir ?? os.homedir();
  const targetDir =
    input.platform === 'launchd'
      ? path.join(baseHome, 'Library', 'LaunchAgents')
      : path.join(baseHome, '.config', 'systemd', 'user');
  fs.mkdirSync(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, input.filename);
  fs.writeFileSync(targetPath, input.content, { encoding: 'utf8', mode: 0o644 });
  return targetPath;
}
