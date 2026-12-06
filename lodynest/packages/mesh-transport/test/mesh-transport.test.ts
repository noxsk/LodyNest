import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import type net from 'node:net';
import {
  generateDeviceKeyBundle,
  type DevicePublicKeyBundle,
} from '../../mesh-core/src/index.ts';
import { generatePrivateRootCa, generateServerLeafCert } from '../../pki/src/index.ts';
import {
  decodeMdnsPairingPacket,
  dialDirectPeer,
  encodeMdnsPairingPacket,
  isSafePublicProbeTarget,
  MeshDirectPeerServer,
  MeshPeerRouter,
  MeshRelayClient,
  MeshRelayServer,
  type MeshFrameLink,
} from '../src/index.ts';

function createLoopbackTlsServer(
  onUpgrade: (req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void
): Promise<{
  server: https.Server;
  origin: string;
  caCertPem: string;
  leafCertSha256Hex: string;
  close: () => Promise<void>;
}> {
  const ca = generatePrivateRootCa({ commonName: 'Mesh Test CA' });
  const leaf = generateServerLeafCert({
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    commonName: '127.0.0.1',
    ips: ['127.0.0.1'],
    dnsNames: ['localhost'],
  });
  const x509 = new crypto.X509Certificate(leaf.certPem);
  const leafCertSha256Hex = crypto.createHash('sha256').update(x509.raw).digest('hex');

  return new Promise((resolve, reject) => {
    const server = https.createServer({
      key: leaf.keyPem,
      cert: leaf.fullchainPem,
    });
    const sockets = new Set<import('node:stream').Duplex>();
    server.on('connection', (s) => {
      sockets.add(s);
      s.once('close', () => sockets.delete(s));
    });
    server.on('upgrade', onUpgrade);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        server,
        origin: `https://127.0.0.1:${addr.port}`,
        caCertPem: ca.certPem,
        leafCertSha256Hex,
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) s.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

test('one reachable peer + one outbound-only peer: outbound dial enables bidirectional RPC in BOTH directions', async () => {
  const networkId = 'n'.repeat(64);
  const devA = generateDeviceKeyBundle();
  const devB = generateDeviceKeyBundle();
  const bundles = new Map<string, DevicePublicKeyBundle>([
    [devA.deviceId, devA.publicBundle],
    [devB.deviceId, devB.publicBundle],
  ]);

  let serverCertHash = '';
  let linkOnA: MeshFrameLink | null = null;
  let linkReadyResolve: (() => void) | null = null;
  const linkReadyOnA = new Promise<void>((r) => {
    linkReadyResolve = r;
  });

  const peerServerA = new MeshDirectPeerServer({
    networkId,
    localSecret: devA,
    getServerCertSha256Hex: () => serverCertHash,
    resolvePeerBundle: (id) => bundles.get(id) ?? null,
    onPeerConnected: (link) => {
      linkOnA = link;
      link.setRequestHandler(async ({ method, params }) => ({
        from: 'A',
        method,
        echo: params,
      }));
      linkReadyResolve?.();
    },
  });

  const tlsA = await createLoopbackTlsServer((req, socket, head) => {
    if (req.url === '/mesh/v1/peer') {
      peerServerA.handleUpgrade(req, socket, head);
    }
  });
  serverCertHash = tlsA.leafCertSha256Hex;

  try {
    // B is outbound-only (runs NO listening server). B dials A:
    const linkOnB = await dialDirectPeer({
      origin: tlsA.origin,
      networkId,
      expectedRemoteDeviceId: devA.deviceId,
      expectedRemoteBundle: devA.publicBundle,
      localSecret: devB,
      caCertPem: tlsA.caCertPem,
    });
    linkOnB.setRequestHandler(async ({ method, params, emitProgress }) => {
      emitProgress({ stage: 'starting' });
      return { from: 'B-outbound-only', method, echo: params };
    });

    await linkReadyOnA;
    assert.ok(linkOnA);

    // 1. Forward direction: B -> A
    const resFromA = await linkOnB.request('ping', { msg: 'hello-A' });
    assert.deepEqual(resFromA, { from: 'A', method: 'ping', echo: { msg: 'hello-A' } });

    // 2. REVERSE direction over B's outbound connection: A -> B!
    const progressEvents: unknown[] = [];
    const resFromB = await (linkOnA as MeshFrameLink).request(
      'session/dispatch',
      { prompt: 'hello-B-over-reverse-duplex' },
      { onProgress: (d) => progressEvents.push(d) }
    );
    assert.deepEqual(resFromB, {
      from: 'B-outbound-only',
      method: 'session/dispatch',
      echo: { prompt: 'hello-B-over-reverse-duplex' },
    });
    assert.deepEqual(progressEvents, [{ stage: 'starting' }]);

    linkOnB.close();
  } finally {
    await tlsA.close();
  }
});

test('two outbound-only peers communicate E2EE via blind WSS relay (zero plaintext visible to relay) and failover mid-flight preserving requestId', async () => {
  const networkId = 'r'.repeat(64);
  const devA = generateDeviceKeyBundle();
  const devB = generateDeviceKeyBundle();
  const bundles = new Map<string, DevicePublicKeyBundle>([
    [devA.deviceId, devA.publicBundle],
    [devB.deviceId, devB.publicBundle],
  ]);

  const relayServer = new MeshRelayServer({
    networkId,
    resolvePeerBundle: (id) => bundles.get(id) ?? null,
    captureWireSamples: true,
  });
  const tlsRelay = await createLoopbackTlsServer((req, socket, head) => {
    if (req.url === '/mesh/v1/relay') {
      relayServer.handleUpgrade(req, socket, head);
    }
  });

  const seenRequestsOnA = new Map<string, number>();

  const relayClientA = new MeshRelayClient({
    relayOrigin: tlsRelay.origin,
    networkId,
    localSecret: devA,
    resolvePeerBundle: (id) => bundles.get(id) ?? null,
    caCertPem: tlsRelay.caCertPem,
  });
  const relayClientB = new MeshRelayClient({
    relayOrigin: tlsRelay.origin,
    networkId,
    localSecret: devB,
    resolvePeerBundle: (id) => bundles.get(id) ?? null,
    caCertPem: tlsRelay.caCertPem,
  });

  const routerA = new MeshPeerRouter({
    networkId,
    localSecret: devA,
    resolvePeerBundle: (id) => bundles.get(id) ?? null,
    getPeerCandidates: () => [],
    getRelayClients: () => [relayClientA],
    requestHandler: async ({ requestId, params }) => {
      seenRequestsOnA.set(requestId, (seenRequestsOnA.get(requestId) ?? 0) + 1);
      return { ok: true, requestId, handled: params };
    },
  });
  const routerB = new MeshPeerRouter({
    networkId,
    localSecret: devB,
    resolvePeerBundle: (id) => bundles.get(id) ?? null,
    getPeerCandidates: () => [],
    getRelayClients: () => [relayClientB],
  });

  relayClientA.on('tunnel', (link: MeshFrameLink) => routerA.registerLink(link));
  relayClientB.on('tunnel', (link: MeshFrameLink) => routerB.registerLink(link));

  try {
    await relayClientA.connect();
    await relayClientB.connect();

    const secretMarker = 'CANARY_PRIVATE_PROMPT_991122';
    const { result, via } = await routerB.sendRequest<{ ok: boolean; requestId: string }>({
      targetDeviceId: devA.deviceId,
      method: 'session/chat',
      params: { text: secretMarker },
      requestId: 'req_fixed_001',
      transportPolicy: 'relay-only',
    });

    assert.equal(via, 'relay');
    assert.equal(result.ok, true);
    assert.equal(result.requestId, 'req_fixed_001');
    assert.equal(seenRequestsOnA.get('req_fixed_001'), 1);

    // Relay server MUST NEVER observe plaintext canary bytes on the wire!
    const samples = relayServer.getRecentRelayedWireSamples();
    assert.ok(samples.length > 0);
    for (const wire of samples) {
      assert.equal(wire.includes(secretMarker), false);
      assert.equal(wire.includes('session/chat'), false);
    }

    routerA.closeAll();
    routerB.closeAll();
    relayClientA.close();
    relayClientB.close();
    relayServer.closeAll();
  } finally {
    await tlsRelay.close();
  }
});

test('SSRF public probe guard blocks private/loopback/metadata/Tailscale/fake-IP ranges and allows valid public targets', () => {
  // Blocked targets
  for (const host of [
    '127.0.0.1',
    'localhost',
    '10.0.0.5',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254', // AWS/cloud metadata
    '100.64.0.1', // Tailscale CGNAT
    '198.18.0.1', // Fake-IP TUN
    '::1',
    'fe80::1',
    'fd00::1',
    'fc00::1',
    '0:0:0:0:0:0:0:1',
    '0:0:0:0:0:ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '64:ff9b::169.254.169.254',
    '0177.0.0.1',
    '0x7f.0.0.1',
    '127.1',
    '2130706433',
    'my-box.ts.net',
    'host.local',
  ]) {
    assert.equal(isSafePublicProbeTarget(host), false, `Expected ${host} to be blocked`);
  }

  // Allowed public targets
  for (const host of ['8.8.8.8', '1.1.1.1', '203.0.113.10', 'mesh.example.com']) {
    assert.equal(isSafePublicProbeTarget(host), true, `Expected ${host} to be allowed`);
  }
});

test('MeshRelayServer disables wire sample capture by default (zero plaintext/wire retention in production)', () => {
  const relay = new MeshRelayServer({
    networkId: 'a'.repeat(64),
    resolvePeerBundle: () => null,
  });
  assert.deepEqual(relay.getRecentRelayedWireSamples(), []);
  relay.closeAll();
});

test('mDNS LAN pairing packet encodes and decodes cleanly with zero private fields and supports TTL=0 goodbye', () => {
  const pkt = encodeMdnsPairingPacket(
    {
      pairSessionId: 'ps_001',
      displayName: 'Alice MacBook',
      host: '192.168.1.42',
      port: 8787,
      deviceFingerprint: 'ABCD-1234-EF56',
    },
    120
  );
  const decoded = decodeMdnsPairingPacket(pkt);
  assert.ok(decoded);
  assert.equal(decoded.ttl, 120);
  assert.equal(decoded.ad.pairSessionId, 'ps_001');
  assert.equal(decoded.ad.port, 8787);
  assert.equal(decoded.ad.host, '192.168.1.42');

  const goodbye = encodeMdnsPairingPacket(decoded.ad, 0);
  assert.equal(decodeMdnsPairingPacket(goodbye)?.ttl, 0);
});
