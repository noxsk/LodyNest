export {
  acceptWebSocketUpgrade,
  DEFAULT_MAX_WS_MESSAGE_BYTES,
  dialPinnedWebSocket,
  MinimalWebSocket,
  type DialWebSocketOptions,
} from './ws-minimal.ts';

export {
  MeshFrameLink,
  type MeshEventFrame,
  type MeshFrameEndpoint,
  type MeshLinkFrame,
  type MeshLinkKind,
  type MeshPingFrame,
  type MeshPongFrame,
  type MeshRpcProgressFrame,
  type MeshRpcRequestFrame,
  type MeshRpcRequestHandler,
  type MeshRpcResponseFrame,
} from './framing.ts';

export {
  dialDirectPeer,
  DIRECT_PEER_HANDSHAKE_DOMAIN,
  MeshDirectPeerServer,
  type DialDirectPeerOptions,
  type DirectPeerServerOptions,
  type PeerBundleResolver,
} from './direct-link.ts';

export {
  MeshRelayClient,
  MeshRelayServer,
  RELAY_AUTH_DOMAIN,
  RELAY_TUNNEL_KEY_DOMAIN,
  type RelayQuotaConfig,
} from './relay.ts';

export {
  isSafePublicProbeTarget,
  isValidMeshEndpointUrl,
  MeshPeerRouter,
  verifyPublicProbeHostResolvesSafely,
  type MeshPeerRouterOptions,
  type PeerCandidateKind,
  type PeerEndpointCandidate,
} from './router.ts';

export {
  classifyRemoteIpScope,
  DEFAULT_MESH_CONNECTION_ADDRESSES,
  detectLocalInterfaceHints,
  isInboundConnectionAllowed,
  isLanIpHost,
  isTailscaleIpHost,
  isValidLanAddressHost,
  isValidTailscaleAddressHost,
  normalizeMeshAddressInput,
  normalizePersistedConnectionAddressConfig,
  resolveMeshConnectionPlan,
  validateMeshConnectionAddressConfig,
  type MeshConnectionAddressConfig,
  type MeshInboundAddressScope,
  type NormalizedMeshAddress,
  type ResolvedMeshConnectionEndpoint,
  type ResolvedMeshConnectionPlan,
} from './address-policy.ts';

export {
  decodeMdnsPairingPacket,
  encodeMdnsPairingPacket,
  encodeMdnsPairingQuery,
  MDNS_MULTICAST_ADDR,
  MDNS_PAIR_SERVICE_TYPE,
  MDNS_PORT,
  startEphemeralLanPairingAdvertiser,
  startEphemeralLanPairingBrowser,
  type EphemeralMdnsHandle,
  type LanPairingAdvertisement,
} from './mdns.ts';
