import dgram from 'node:dgram';

export const MDNS_MULTICAST_ADDR = '224.0.0.251';
export const MDNS_PORT = 5353;
export const MDNS_PAIR_SERVICE_TYPE = '_lodynest-pair._tcp.local';

export interface LanPairingAdvertisement {
  pairSessionId: string;
  displayName: string;
  host: string;
  port: number;
  deviceFingerprint: string;
}

function encodeDnsName(name: string): Buffer {
  const labels = name.replace(/\.+$/, '').split('.').filter(Boolean);
  const parts: Buffer[] = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8');
    if (buf.length > 63) throw new Error(`DNS label too long: ${label}`);
    parts.push(Buffer.from([buf.length]), buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function decodeDnsName(packet: Buffer, offset: number): { name: string; nextOffset: number } {
  const labels: string[] = [];
  const visited = new Set<number>();
  let pos = offset;
  let jumped = false;
  let endOffset = offset;
  let hops = 0;

  while (pos < packet.length && hops++ < 64) {
    if (visited.has(pos)) {
      throw new Error('DNS pointer loop detected');
    }
    visited.add(pos);
    const len = packet[pos]!;
    if (len === 0) {
      if (!jumped) endOffset = pos + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= packet.length) throw new Error('Truncated DNS pointer');
      const ptr = ((len & 0x3f) << 8) | packet[pos + 1]!;
      if (ptr >= packet.length) throw new Error('Out-of-bounds DNS pointer');
      if (!jumped) {
        endOffset = pos + 2;
        jumped = true;
      }
      pos = ptr;
      continue;
    }
    if ((len & 0xc0) !== 0) {
      throw new Error('Invalid DNS label prefix');
    }
    pos += 1;
    if (pos + len > packet.length) throw new Error('Truncated DNS label');
    labels.push(packet.subarray(pos, pos + len).toString('utf8'));
    pos += len;
    if (!jumped) endOffset = pos;
  }
  return { name: labels.join('.'), nextOffset: endOffset };
}

function isMdnsPairingQuery(packet: Buffer): boolean {
  try {
    if (packet.length < 12) return false;
    const flags = packet.readUInt16BE(2);
    if ((flags & 0x8000) !== 0) return false; // Must be a query
    const qdCount = packet.readUInt16BE(4);
    if (qdCount < 1 || qdCount > 32) return false;
    let offset = 12;
    for (let i = 0; i < qdCount; i++) {
      const q = decodeDnsName(packet, offset);
      offset = q.nextOffset + 4;
      if (offset > packet.length) return false;
      const lower = q.name.toLowerCase();
      if (lower === MDNS_PAIR_SERVICE_TYPE || lower === '_services._dns-sd._udp.local') {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function encodeTxtRecord(entries: Record<string, string>): Buffer {
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(entries)) {
    const raw = Buffer.from(`${k}=${v}`, 'utf8');
    if (raw.length > 255) continue;
    chunks.push(Buffer.from([raw.length]), raw);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : Buffer.from([0]);
}

function decodeTxtRecord(rdata: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < rdata.length) {
    const len = rdata[pos++]!;
    if (len === 0 || pos + len > rdata.length) break;
    const str = rdata.subarray(pos, pos + len).toString('utf8');
    pos += len;
    const eq = str.indexOf('=');
    if (eq > 0) {
      out[str.slice(0, eq)] = str.slice(eq + 1);
    }
  }
  return out;
}

/**
 * Encodes a minimal RFC 6762 mDNS response packet carrying a single TXT record
 * for `_lodynest-pair._tcp.local`. Contains ONLY non-sensitive pairing session
 * discovery fields (never secrets or private workspace names).
 */
export function encodeMdnsPairingPacket(ad: LanPairingAdvertisement, ttlSeconds = 120): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // ID = 0 for mDNS
  header.writeUInt16BE(0x8400, 2); // QR=1, AA=1 (Authoritative response)
  header.writeUInt16BE(0, 4); // QDCOUNT
  header.writeUInt16BE(1, 6); // ANCOUNT
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  const name = encodeDnsName(MDNS_PAIR_SERVICE_TYPE);
  const rdata = encodeTxtRecord({
    id: ad.pairSessionId,
    name: ad.displayName.slice(0, 48),
    host: ad.host,
    port: String(ad.port),
    fp: ad.deviceFingerprint,
  });
  const rrHeader = Buffer.alloc(10);
  rrHeader.writeUInt16BE(16, 0); // TYPE = TXT
  rrHeader.writeUInt16BE(0x8001, 2); // CLASS = IN + cache-flush
  rrHeader.writeUInt32BE(ttlSeconds, 4);
  rrHeader.writeUInt16BE(rdata.length, 8);

  return Buffer.concat([header, name, rrHeader, rdata]);
}

export function encodeMdnsPairingQuery(): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(1, 4); // QDCOUNT = 1
  const qname = encodeDnsName(MDNS_PAIR_SERVICE_TYPE);
  const qtail = Buffer.alloc(4);
  qtail.writeUInt16BE(16, 0); // QTYPE = TXT
  qtail.writeUInt16BE(1, 2); // QCLASS = IN
  return Buffer.concat([header, qname, qtail]);
}

export function decodeMdnsPairingPacket(
  packet: Buffer
): { ad: LanPairingAdvertisement; ttl: number } | null {
  try {
    if (packet.length < 12) return null;
    const flags = packet.readUInt16BE(2);
    if ((flags & 0x8000) === 0) return null; // Not a response
    const qdCount = packet.readUInt16BE(4);
    const anCount = packet.readUInt16BE(6);
    if (qdCount > 32 || anCount < 1 || anCount > 64) return null;

    let offset = 12;
    for (let i = 0; i < qdCount; i++) {
      const q = decodeDnsName(packet, offset);
      offset = q.nextOffset + 4;
    }

    for (let i = 0; i < anCount; i++) {
      const rec = decodeDnsName(packet, offset);
      offset = rec.nextOffset;
      if (offset + 10 > packet.length) return null;
      const type = packet.readUInt16BE(offset);
      const ttl = packet.readUInt32BE(offset + 4);
      const rdlen = packet.readUInt16BE(offset + 8);
      offset += 10;
      if (offset + rdlen > packet.length) return null;
      const rdata = packet.subarray(offset, offset + rdlen);
      offset += rdlen;

      if (rec.name.toLowerCase() === MDNS_PAIR_SERVICE_TYPE && type === 16) {
        const kv = decodeTxtRecord(rdata);
        const port = Number(kv.port);
        if (kv.id && kv.name && kv.host && Number.isInteger(port) && port > 0 && kv.fp) {
          return {
            ttl,
            ad: {
              pairSessionId: kv.id,
              displayName: kv.name,
              host: kv.host,
              port,
              deviceFingerprint: kv.fp,
            },
          };
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export interface EphemeralMdnsHandle {
  stop(): void;
}

/**
 * Ephemeral LAN pairing advertiser (active strictly while the pairing modal is
 * open). Broadcasts immediately and sends a TTL=0 goodbye packet upon `stop()`.
 */
export function startEphemeralLanPairingAdvertiser(
  ad: LanPairingAdvertisement,
  options?: { port?: number; multicastAddr?: string; intervalMs?: number }
): EphemeralMdnsHandle {
  const port = options?.port ?? MDNS_PORT;
  const addr = options?.multicastAddr ?? MDNS_MULTICAST_ADDR;
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.unref();
  const announcePacket = encodeMdnsPairingPacket(ad, 120);
  const goodbyePacket = encodeMdnsPairingPacket(ad, 0);
  let stopped = false;
  let bound = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  socket.on('error', () => {
    // Best-effort LAN discovery; never crash host daemon on restricted networks
  });

  socket.bind(port, () => {
    if (stopped) {
      try {
        socket.close();
      } catch {
        // Ignore
      }
      return;
    }
    bound = true;
    try {
      socket.addMembership(addr);
      socket.setMulticastTTL(255);
      socket.send(announcePacket, port, addr);
      timer = setInterval(() => {
        if (!stopped) socket.send(announcePacket, port, addr);
      }, options?.intervalMs ?? 3_000);
      timer.unref();
    } catch {
      // Ignore multicast bind issues in isolated sandboxes
    }
  });

  let lastQueryReplyAt = 0;
  socket.on('message', (msg) => {
    if (stopped) return;
    // Respond ONLY to queries specifically asking for `_lodynest-pair._tcp.local`, rate-limited to 1/sec.
    if (isMdnsPairingQuery(msg)) {
      const now = Date.now();
      if (now - lastQueryReplyAt < 1_000) return;
      lastQueryReplyAt = now;
      try {
        socket.send(announcePacket, port, addr);
      } catch {
        // Ignore
      }
    }
  });

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer) clearInterval(timer);
      if (!bound) {
        try {
          socket.close();
        } catch {
          // Ignore
        }
        return;
      }
      try {
        socket.send(goodbyePacket, port, addr, () => {
          try {
            socket.close();
          } catch {
            // Ignore
          }
        });
      } catch {
        try {
          socket.close();
        } catch {
          // Ignore
        }
      }
    },
  };
}

/**
 * Ephemeral LAN browser discovering peers currently displaying a LAN short code.
 */
export function startEphemeralLanPairingBrowser(
  onUpdate: (peers: LanPairingAdvertisement[]) => void,
  options?: { port?: number; multicastAddr?: string }
): EphemeralMdnsHandle {
  const port = options?.port ?? MDNS_PORT;
  const addr = options?.multicastAddr ?? MDNS_MULTICAST_ADDR;
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.unref();
  const discovered = new Map<string, LanPairingAdvertisement>();
  let stopped = false;
  let queryTimer: ReturnType<typeof setInterval> | null = null;

  socket.on('error', () => {
    // Best-effort LAN discovery
  });

  socket.on('message', (msg) => {
    if (stopped) return;
    const parsed = decodeMdnsPairingPacket(msg);
    if (!parsed) return;
    if (parsed.ttl === 0) {
      if (discovered.delete(parsed.ad.pairSessionId)) {
        onUpdate([...discovered.values()]);
      }
      return;
    }
    discovered.set(parsed.ad.pairSessionId, parsed.ad);
    onUpdate([...discovered.values()]);
  });

  socket.bind(port, () => {
    if (stopped) return;
    try {
      socket.addMembership(addr);
      const q = encodeMdnsPairingQuery();
      socket.send(q, port, addr);
      queryTimer = setInterval(() => {
        if (!stopped) socket.send(q, port, addr);
      }, 2_500);
      queryTimer.unref();
    } catch {
      // Ignore restricted multicast environments
    }
  });

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (queryTimer) clearInterval(queryTimer);
      try {
        socket.close();
      } catch {
        // Ignore
      }
    },
  };
}
