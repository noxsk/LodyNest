/**
 * Upstream contract guard for LodyNest Web (8787 Mesh Native Web).
 *
 * Ensures upstream Lody's Local Data Plane v7 protocol, narrow Vite alias seams,
 * Electron IPC push/send channels, and source transform anchors have not drifted.
 * Runs as part of `npm run check:upstream-contracts` on every upstream pull.
 */
import fs from 'node:fs';
import path from 'node:path';
import { LODYNEST_ROOT, resolveUpstreamLodyRoot } from './lib/upstream.mjs';
import {
  transformUpstreamCreateWorkspaceRuntimeForWebMesh,
  transformUpstreamMachineRpcFacadeForWebMesh,
} from '../apps/web-mesh/src/web-mesh-runtime-policy.ts';

const lodyRoot = resolveUpstreamLodyRoot();
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

function readUpstream(relPath) {
  const full = path.join(lodyRoot, relPath);
  if (!fs.existsSync(full)) {
    failures.push(`Missing upstream file: ${relPath}`);
    return null;
  }
  return fs.readFileSync(full, 'utf8');
}

// 1. Local Data Plane protocol version === 7
const dpSrc = readUpstream('packages/shared/src/local-loro-data-plane.ts');
if (dpSrc !== null) {
  check(
    /export\s+const\s+LOCAL_LORO_DATA_PLANE_PROTOCOL_VERSION\s*=\s*7\b/.test(dpSrc),
    'LOCAL_LORO_DATA_PLANE_PROTOCOL_VERSION drifted from 7 in packages/shared/src/local-loro-data-plane.ts'
  );
}

// 2. Verify all 4 narrow Vite alias target seams & expected exports
const seamContracts = [
  {
    file: 'packages/components/src/providers/local-platform-provider.ts',
    exports: [
      'LOCAL_WORKSPACE_FALLBACK_SLUG',
      'getLocalPlatformProvider',
      'retryLocalPlatformSnapshot',
      'useImplicitLocalWorkspace',
      'useLocalPlatformWorkspacesState',
      'getLocalWorkspaceSlug',
    ],
  },
  {
    file: 'packages/components/src/providers/local-loro-data-plane-connection.ts',
    exports: ['createLocalLoroDataPlaneConnection'],
  },
  {
    file: 'packages/components/src/atoms/local-probe.ts',
    exports: [
      'localProbeResultAtom',
      'lastKnownLocalMachineIdAtom',
      'localProbeAttemptedAtom',
      'localAgentEnabledAtom',
      'localCliStartingAtom',
      'localMachineIdAtom',
      'localHomeDirAtom',
      'localProbeEffectAtom',
    ],
  },
  {
    file: 'packages/components/src/lib/electron-ipc-client.ts',
    exports: [
      'createLodyIpcProxy',
      'getIpcServices',
      'onIpcEvent',
      'sendIpc',
      'sendLocalSessionControl',
      'getPublicBrowserBridge',
    ],
  },
];

for (const seam of seamContracts) {
  const src = readUpstream(seam.file);
  if (src === null) continue;
  for (const sym of seam.exports) {
    const re = new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|type|interface)\\s+${sym}\\b`);
    check(re.test(src), `Upstream seam ${seam.file} missing expected export "${sym}"`);
  }
}

// 3. Verify Electron IPC channel names used by MeshWebBridge
const ipcSrc = readUpstream('packages/shared/src/electron-ipc.ts');
const ipcChannelsSrc = readUpstream('packages/shared/src/electron-ipc-channels.ts');
const combinedIpcSrc = `${ipcSrc ?? ''}\n${ipcChannelsSrc ?? ''}`;
if (ipcSrc !== null) {
  check(
    combinedIpcSrc.includes('ElectronLocalPlatformSnapshot'),
    'packages/shared/src/electron-ipc.ts missing ElectronLocalPlatformSnapshot'
  );
  for (const ch of [
    'loro.subscribe',
    'loro.send',
    'loro.event',
    'loro.status',
    'cli.subscribe',
    'cli.state',
    'sessionControl.response',
  ]) {
    check(
      combinedIpcSrc.includes(`'${ch}'`) || combinedIpcSrc.includes(`"${ch}"`),
      `packages/shared/src/electron-ipc*.ts missing expected IPC channel "${ch}"`
    );
  }
}

// 4. Verify real upstream runtime files transform cleanly via our contract-guarded transforms
const runtimeSrc = readUpstream('packages/components/src/providers/create-workspace-runtime.ts');
if (runtimeSrc !== null) {
  try {
    const transformed = transformUpstreamCreateWorkspaceRuntimeForWebMesh(runtimeSrc);
    check(
      transformed.includes('__LODYNEST_WEB_MESH__'),
      'transformUpstreamCreateWorkspaceRuntimeForWebMesh did not inject __LODYNEST_WEB_MESH__'
    );
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }
}

const rpcFacadeSrc = readUpstream('packages/components/src/providers/workspace-machine-rpc-facade.ts');
if (rpcFacadeSrc !== null) {
  try {
    const transformed = transformUpstreamMachineRpcFacadeForWebMesh(rpcFacadeSrc);
    check(
      transformed.includes('__LODYNEST_WEB_MESH__'),
      'transformUpstreamMachineRpcFacadeForWebMesh did not inject __LODYNEST_WEB_MESH__'
    );
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }
}

// 5. Verify upstream CLI local-probe `/state`, `workspace-catalog.json`, and `/session-control` stream contracts
if (ipcSrc !== null) {
  check(
    ipcSrc.includes('connectedWorkspaces: z.array(CliRuntimeWorkspaceSchema)'),
    'packages/shared/src/electron-ipc.ts CliRuntimeStateSchema missing connectedWorkspaces'
  );
}
const localIpcSrc = readUpstream('packages/shared/src/node/local-ipc.ts');
if (localIpcSrc !== null) {
  check(
    localIpcSrc.includes("LOCAL_SESSION_CONTROL_STREAM_MEDIA_TYPE = 'application/x-ndjson'"),
    'packages/shared/src/node/local-ipc.ts LOCAL_SESSION_CONTROL_STREAM_MEDIA_TYPE drifted'
  );
  check(
    localIpcSrc.includes("kind: z.literal('response')") &&
      localIpcSrc.includes("kind: z.literal('complete')") &&
      localIpcSrc.includes("kind: z.literal('error')"),
    'packages/shared/src/node/local-ipc.ts LocalSessionControlStreamFrameSchema drifted'
  );
}
const catalogPathSrc = readUpstream('packages/shared/src/node/local-workspace-catalog.ts');
if (catalogPathSrc !== null) {
  check(
    catalogPathSrc.includes("'workspace-catalog.json'"),
    'packages/shared/src/node/local-workspace-catalog.ts catalog filename drifted'
  );
}

// 6. Verify apps/web-mesh seam files exist strictly inside lodynest/
for (const localRel of [
  'apps/web-mesh/vite.config.ts',
  'apps/web-mesh/src/main.tsx',
  'apps/web-mesh/src/ws-bridge-client.ts',
  'apps/web-mesh/src/mesh-web-ipc-client.ts',
  'apps/web-mesh/src/mesh-web-platform-provider.ts',
  'apps/web-mesh/src/mesh-web-data-plane-connection.ts',
  'apps/web-mesh/src/mesh-web-probe.ts',
  'apps/web-mesh/src/web-mesh-runtime-policy.ts',
]) {
  check(fs.existsSync(path.join(LODYNEST_ROOT, localRel)), `Missing LodyNest Web Mesh file: ${localRel}`);
}

if (failures.length > 0) {
  console.error('[check:mesh-web-contracts] FAIL:');
  for (const f of failures) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}

console.log(
  '[check:mesh-web-contracts] OK: Data Plane v7, 4 Vite seams, 7 IPC channels, and 2 runtime transforms match upstream Lody.'
);
