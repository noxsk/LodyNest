export {
  deriveDeterministicTurnId,
  MeshSqliteStore,
  type ExecutionJournalEntry,
  type ExecutionJournalStatus,
  type TeamAccountRow,
  type TeamAuditEntry,
  type TeamInviteRow,
  type TeamPendingApprovalRow,
  type WebAuthConfigRow,
  type WebAuthMode,
  type WebEnrollTokenRow,
  type WebPasskeyRow,
  type WebSessionRow,
} from './storage.ts';

export {
  MESH_DATA_PLANE_FRAME_TOPIC,
  MeshHostCliSidecar,
  UpstreamLocalCliIpcAdapter,
  type HostBridgeDeps,
  type LocalCliHostAdapter,
  type LocalDataPlaneHandle,
  type LocalSessionMessage,
  type LocalSessionSummary,
  type LocalWorkspaceDescriptor,
  type UpstreamLocalRunFile,
} from './local-cli-bridge.ts';

export {
  buildDeviceHttpAuthHeaders,
  MeshCenterServer,
  type CenterServerRole,
  type MeshCenterServerOptions,
  type MeshWebBridgeHandler,
} from './center-server.ts';

export {
  buildExpectedWebAuthnOrigins,
  buildSessionClearCookieHeader,
  buildSessionSetCookieHeader,
  decodeWebAuthnCbor,
  extractHostnameFromHostHeader,
  isIpLiteralHost,
  isValidWebAuthnRpId,
  matchesWebAuthnRpId,
  MeshWebAuthError,
  MeshWebAuthService,
  normalizePasskeyRpId,
  parseAuthenticatorData,
  parseCookieHeader,
  parseCosePublicKey,
  validateSameOriginRequest,
  verifyWebAuthnAssertion,
  verifyWebAuthnRegistration,
  WEB_CSRF_HEADER_NAME,
  WEB_SESSION_COOKIE_NAME,
  type MeshWebAdminSnapshot,
  type MeshWebAuthServiceOptions,
  type MeshWebPublicPasskey,
  type MeshWebPublicSession,
  type MeshWebPublicStatus,
  type ParsedAuthenticatorData,
} from './web-auth.ts';

export {
  buildMeshWebCspHeader,
  renderMeshWebBootstrapHtml,
  renderMeshWebLoginCss,
  renderMeshWebLoginHtml,
  renderMeshWebLoginJs,
} from './web-login-page.ts';

export {
  decodeLogicalMeshWorkspaceId,
  encodeLogicalMeshWorkspaceId,
  isDisabledWebIpcChannel,
  MeshWebBridge,
  type MeshInProcessClientHandle,
  type MeshUnifiedIpcController,
  type OfflineReplicaSessionView,
  type UnifiedWorkspaceRoute,
} from './web-bridge.ts';

export {
  MeshLoopbackAdapter,
  type LoopbackWorkspaceEntry,
  type MeshLoopbackController,
} from './loopback-adapter.ts';

export {
  LodyNestMeshNode,
  resolveDefaultMeshDataDir,
  type LodyNestMeshNodeOptions,
  type MeshNodeSnapshot,
  type PersistedMeshNodeConfig,
} from './mesh-node.ts';

export type {
  MeshConnectionAddressConfig,
  ResolvedMeshConnectionEndpoint,
} from '../../mesh-transport/src/index.ts';
