/**
 * Narrow, contract-guarded source transforms applied ONLY during the
 * `@lodynest/web-mesh` Vite build so upstream `Lody/packages/components` routes
 * Local Data Plane v7, `/session-control`, `/machine-rpc`, and `/local-project-control`
 * through our authenticated `/web/v1/bridge` virtual IPC WITHOUT setting
 * `window.__LODY_ELECTRON__ = true` (which would expose Desktop-only UI controls).
 *
 * Zero upstream files are modified; `scripts/check-mesh-web-contracts.mjs` verifies
 * every anchor in CI on every upstream pull.
 */

const WEB_MESH_BRIDGE_EXPR =
  '(window.__LODY_ELECTRON__ || Boolean((window as unknown as { __LODYNEST_WEB_MESH__?: boolean }).__LODYNEST_WEB_MESH__))';

const NOT_WEB_MESH_BRIDGE_EXPR =
  '(!window.__LODY_ELECTRON__ && !(window as unknown as { __LODYNEST_WEB_MESH__?: boolean }).__LODYNEST_WEB_MESH__)';

export function transformUpstreamCreateWorkspaceRuntimeForWebMesh(code: string): string {
  const dataPlaneTarget =
    'const isElectronLocalDataPlaneEnabled = (): boolean => {\n  if (typeof window === \'undefined\') return false;\n  if (!window.__LODY_ELECTRON__) return false;';
  if (!code.includes(dataPlaneTarget)) {
    throw new Error(
      'Upstream drift: create-workspace-runtime.ts missing isElectronLocalDataPlaneEnabled __LODY_ELECTRON__ guard'
    );
  }

  const sessionControlTarget =
    'const canUseLocalSessionControl = (message: ClientToServer): boolean => {\n    if (typeof window === \'undefined\') {\n      return false;\n    }\n    if (!window.__LODY_ELECTRON__) {\n      return false;\n    }';
  if (!code.includes(sessionControlTarget)) {
    throw new Error(
      'Upstream drift: create-workspace-runtime.ts missing canUseLocalSessionControl __LODY_ELECTRON__ guard'
    );
  }

  let out = code.replace(
    dataPlaneTarget,
    `const isElectronLocalDataPlaneEnabled = (): boolean => {\n  if (typeof window === 'undefined') return false;\n  if (${NOT_WEB_MESH_BRIDGE_EXPR}) return false;`
  );
  out = out.replace(
    sessionControlTarget,
    `const canUseLocalSessionControl = (message: ClientToServer): boolean => {\n    if (typeof window === 'undefined') {\n      return false;\n    }\n    if (${NOT_WEB_MESH_BRIDGE_EXPR}) {\n      return false;\n    }`
  );
  return out;
}

export function transformUpstreamMachineRpcFacadeForWebMesh(code: string): string {
  const localControlTarget =
    "if (typeof window === 'undefined' || !window.__LODY_ELECTRON__ || !getLocalMachineRpcSender())";
  if (!code.includes(localControlTarget)) {
    throw new Error(
      'Upstream drift: workspace-machine-rpc-facade.ts missing canUseLocalMachineRpc local-control guard'
    );
  }

  const canUseTarget =
    "typeof window !== 'undefined' &&\n      window.__LODY_ELECTRON__ &&\n      getLocalMachineRpcSender() &&\n      targetRouter.getPlaneForMachine(machineId) === 'local'";
  if (!code.includes(canUseTarget)) {
    throw new Error(
      'Upstream drift: workspace-machine-rpc-facade.ts missing canUseLocalMachineRpc route guard'
    );
  }

  const filePreviewMemberTarget =
    'if (memberRoot && (await canUseLocalMachineRpc(machineId))) {';
  if (!code.includes(filePreviewMemberTarget)) {
    throw new Error(
      'Upstream drift: workspace-machine-rpc-facade.ts missing requestFilePreviewV3 memberRoot local RPC hook'
    );
  }

  const gitStateTarget =
    "window.__LODY_ELECTRON__ &&\n        getIpcServices() &&\n        targetRouter.getPlaneForMachine(machineId) === 'local'";
  const branchesTarget =
    'typeof window !== \'undefined\' &&\n        window.__LODY_ELECTRON__ &&\n        getIpcServices() &&\n        (deps.isLocalControlMachine?.(machineId) ||';
  const controlTarget =
    'const ipc = getIpcServices();\n      if (\n        ipc &&\n        window.__LODY_ELECTRON__ &&\n        (targetRouter.getPlaneForMachine(request.machineId) === \'local\' ||\n          deps.isLocalControlMachine?.(request.machineId) === true)';

  if (!code.includes(gitStateTarget) || !code.includes(branchesTarget) || !code.includes(controlTarget)) {
    throw new Error(
      'Upstream drift: workspace-machine-rpc-facade.ts missing localProjects __LODY_ELECTRON__ guards'
    );
  }

  let out = code
    .replace(
      localControlTarget,
      `if (typeof window === 'undefined' || ${NOT_WEB_MESH_BRIDGE_EXPR} || !getLocalMachineRpcSender())`
    )
    .replace(
      canUseTarget,
      `typeof window !== 'undefined' &&\n      ${WEB_MESH_BRIDGE_EXPR} &&\n      getLocalMachineRpcSender() &&\n      targetRouter.getPlaneForMachine(machineId) === 'local'`
    )
    .replace(
      filePreviewMemberTarget,
      'if ((memberRoot || Boolean((window as unknown as { __LODYNEST_WEB_MESH__?: boolean }).__LODYNEST_WEB_MESH__)) && (await canUseLocalMachineRpc(machineId))) {'
    )
    .replace(
      gitStateTarget,
      `${WEB_MESH_BRIDGE_EXPR} &&\n        getIpcServices() &&\n        targetRouter.getPlaneForMachine(machineId) === 'local'`
    )
    .replace(
      branchesTarget,
      `typeof window !== 'undefined' &&\n        ${WEB_MESH_BRIDGE_EXPR} &&\n        getIpcServices() &&\n        (deps.isLocalControlMachine?.(machineId) ||`
    )
    .replace(
      controlTarget,
      `const ipc = getIpcServices();\n      if (\n        ipc &&\n        ${WEB_MESH_BRIDGE_EXPR} &&\n        (targetRouter.getPlaneForMachine(request.machineId) === 'local' ||\n          deps.isLocalControlMachine?.(request.machineId) === true)`
    );

  return out;
}
