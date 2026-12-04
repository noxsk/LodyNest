import crypto from 'node:crypto';
import net from 'node:net';
import {
  derBitString,
  derBoolean,
  derContextExplicit,
  derContextImplicit,
  derInteger,
  derOctetString,
  derOid,
  derSequence,
  derSet,
  derTime,
  derToPem,
  derUtf8String,
} from './asn1.ts';

const OID_COMMON_NAME = '2.5.4.3';
const OID_ORGANIZATION = '2.5.4.10';
const OID_ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const OID_SUBJECT_KEY_IDENTIFIER = '2.5.29.14';
const OID_KEY_USAGE = '2.5.29.15';
const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_AUTHORITY_KEY_IDENTIFIER = '2.5.29.35';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export interface NameAttribute {
  oid: string;
  value: string;
}

export interface GeneratedCaBundle {
  certPem: string;
  keyPem: string;
  subjectKeyIdHex: string;
  serialHex: string;
}

export interface GeneratedLeafBundle {
  certPem: string;
  keyPem: string;
  fullchainPem: string;
  serialHex: string;
  sanIps: string[];
  sanDns: string[];
  notAfterIso: string;
}

export interface CreateLeafOptions {
  caCertPem: string;
  caKeyPem: string;
  commonName: string;
  ips?: readonly string[];
  dnsNames?: readonly string[];
  /** Apple macOS/iOS caps TLS leaf cert lifetime at 398 days; default is 365 days. */
  validityDays?: number;
  now?: Date;
}

function randomSerialNumber(): Buffer {
  const bytes = crypto.randomBytes(16);
  // Ensure positive non-zero 128-bit integer per RFC 5280 §4.1.2.2.
  bytes[0] = (bytes[0]! & 0x7f) | 0x01;
  return bytes;
}

function encodeName(attributes: readonly NameAttribute[]): Buffer {
  return derSequence(
    attributes.map((attr) => derSet([derSequence([derOid(attr.oid), derUtf8String(attr.value)])]))
  );
}

function encodeExtension(oid: string, value: Buffer, critical = false): Buffer {
  const fields: Buffer[] = [derOid(oid)];
  if (critical) fields.push(derBoolean(true));
  fields.push(derOctetString(value));
  return derSequence(fields);
}

/**
 * Extracts raw uncompressed public key bytes from a SubjectPublicKeyInfo DER
 * buffer to compute a standard 20-byte SubjectKeyIdentifier.
 */
function computeSkiFromSpki(spkiDer: Buffer): Buffer {
  return crypto.createHash('sha256').update(spkiDer).digest().subarray(0, 20);
}

function encodeIpv4(ip: string): Buffer {
  const octets = ip.split('.').map((part) => Number(part));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`Invalid IPv4 address for SAN: ${ip}`);
  }
  return Buffer.from(octets);
}

function encodeIpv6(ip: string): Buffer {
  const normalized = ip.replace(/^\[|\]$/g, '');
  const parts = normalized.split('::');
  if (parts.length > 2) {
    throw new Error(`Invalid IPv6 address for SAN: ${ip}`);
  }
  const parseGroup = (segment: string): number[] => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const words: number[] = [];
    for (const token of tokens) {
      if (token.includes('.')) {
        const v4 = encodeIpv4(token);
        words.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
      } else {
        const parsed = Number.parseInt(token, 16);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0xffff) {
          throw new Error(`Invalid IPv6 hextet "${token}" in ${ip}`);
        }
        words.push(parsed);
      }
    }
    return words;
  };
  const left = parseGroup(parts[0] ?? '');
  const right = parts.length === 2 ? parseGroup(parts[1] ?? '') : [];
  const missing = 8 - (left.length + right.length);
  if ((parts.length === 1 && missing !== 0) || (parts.length === 2 && missing < 1)) {
    throw new Error(`Invalid IPv6 address length for SAN: ${ip}`);
  }
  const words = [...left, ...new Array<number>(missing).fill(0), ...right];
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    out.writeUInt16BE(words[i]!, i * 2);
  }
  return out;
}

function encodeIpSan(ip: string): Buffer {
  const stripped = ip.trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(stripped);
  if (version === 4) {
    return derContextImplicit(7, encodeIpv4(stripped));
  }
  if (version === 6) {
    return derContextImplicit(7, encodeIpv6(stripped));
  }
  throw new Error(`Expected IPv4 or IPv6 address for SAN, got "${ip}"`);
}

function encodeDnsSan(hostname: string): Buffer {
  const trimmed = hostname.trim().toLowerCase();
  if (!trimmed || !/^[a-z0-9*.-]+$/.test(trimmed)) {
    throw new Error(`Invalid DNS hostname for SAN: "${hostname}"`);
  }
  return derContextImplicit(2, Buffer.from(trimmed, 'ascii'));
}

function signCertificate(tbsCertDer: Buffer, issuerKey: crypto.KeyObject): Buffer {
  // RFC 5758 §3.2: ecdsa-with-SHA256 MUST omit parameters.
  const sigAlg = derSequence([derOid(OID_ECDSA_WITH_SHA256)]);
  const signature = crypto.sign('sha256', tbsCertDer, issuerKey);
  return derSequence([tbsCertDer, sigAlg, derBitString(signature, 0)]);
}

/**
 * Generates an ECDSA P-256 Private Root CA certificate (CA:TRUE, pathlen:0).
 */
export function generatePrivateRootCa(options?: {
  commonName?: string;
  organization?: string;
  validityDays?: number;
  now?: Date;
}): GeneratedCaBundle {
  const now = options?.now ?? new Date();
  const validityDays = options?.validityDays ?? 3650;
  const keyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = keyPair.publicKey.export({ type: 'spki', format: 'der' });
  const ski = computeSkiFromSpki(spkiDer);
  const serial = randomSerialNumber();
  const suffix = ski.subarray(0, 4).toString('hex').toUpperCase();

  const subject = encodeName([
    { oid: OID_ORGANIZATION, value: options?.organization ?? 'LodyNest' },
    { oid: OID_COMMON_NAME, value: options?.commonName ?? `LodyNest Private Root CA (${suffix})` },
  ]);

  const notBefore = new Date(now.getTime() - FIVE_MINUTES_MS);
  const notAfter = new Date(now.getTime() + validityDays * ONE_DAY_MS);

  const extensions = derSequence([
    // BasicConstraints: CA=TRUE, pathLenConstraint=0
    encodeExtension(OID_BASIC_CONSTRAINTS, derSequence([derBoolean(true), derInteger(0)]), true),
    // KeyUsage: keyCertSign (bit 5) | cRLSign (bit 6) => 0x06, 1 unused bit
    encodeExtension(OID_KEY_USAGE, derBitString(Buffer.from([0x06]), 1), true),
    // SubjectKeyIdentifier
    encodeExtension(OID_SUBJECT_KEY_IDENTIFIER, derOctetString(ski), false),
  ]);

  const tbsCert = derSequence([
    derContextExplicit(0, derInteger(2)), // v3
    derInteger(serial),
    derSequence([derOid(OID_ECDSA_WITH_SHA256)]),
    subject, // self-signed issuer
    derSequence([derTime(notBefore), derTime(notAfter)]),
    subject,
    spkiDer,
    derContextExplicit(3, extensions),
  ]);

  const certDer = signCertificate(tbsCert, keyPair.privateKey);
  const certPem = derToPem(certDer, 'CERTIFICATE');
  const keyPem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  // Self-verify via Node's native X509Certificate parser.
  const parsed = new crypto.X509Certificate(certPem);
  if (!parsed.ca || !parsed.verify(parsed.publicKey)) {
    throw new Error('Generated Root CA failed self-verification');
  }

  return {
    certPem,
    keyPem,
    subjectKeyIdHex: ski.toString('hex'),
    serialHex: serial.toString('hex'),
  };
}

/**
 * Generates an ECDSA P-256 TLS Server Leaf certificate signed by the Private Root CA
 * with multi-SAN support (public IP, Tailscale IP, loopback, optional DNS names).
 */
export function generateServerLeafCert(options: CreateLeafOptions): GeneratedLeafBundle {
  const now = options.now ?? new Date();
  const validityDays = options.validityDays ?? 365;
  if (validityDays <= 0 || validityDays > 398) {
    throw new RangeError(
      `Server leaf validityDays must be in 1..398 for Apple/modern browser compatibility (got ${validityDays})`
    );
  }

  const caCert = new crypto.X509Certificate(options.caCertPem);
  const caKey = crypto.createPrivateKey(options.caKeyPem);
  const caSpkiDer = caCert.publicKey.export({ type: 'spki', format: 'der' });
  const caSki = computeSkiFromSpki(caSpkiDer);

  const keyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = keyPair.publicKey.export({ type: 'spki', format: 'der' });
  const leafSki = computeSkiFromSpki(spkiDer);
  const serial = randomSerialNumber();

  // Extract issuer Subject DER directly by parsing CA cert's subject lines or reconstructing identically.
  // Because our CA always uses (O, CN), reading exact raw attributes from X509Certificate.subject ensures exact match!
  const caSubjectAttributes: NameAttribute[] = [];
  for (const line of caCert.subject.split('\n')) {
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (key === 'O') caSubjectAttributes.push({ oid: OID_ORGANIZATION, value: val });
    else if (key === 'CN') caSubjectAttributes.push({ oid: OID_COMMON_NAME, value: val });
  }
  if (caSubjectAttributes.length === 0) {
    throw new Error('Unsupported CA subject structure');
  }

  const issuer = encodeName(caSubjectAttributes);
  const subject = encodeName([
    { oid: OID_ORGANIZATION, value: 'LodyNest' },
    { oid: OID_COMMON_NAME, value: options.commonName },
  ]);

  const sanIps = [...new Set((options.ips ?? []).map((ip) => ip.trim()).filter(Boolean))];
  const sanDns = [
    ...new Set((options.dnsNames ?? []).map((dns) => dns.trim().toLowerCase()).filter(Boolean)),
  ];
  if (sanIps.length === 0 && sanDns.length === 0) {
    throw new Error('Server leaf certificate requires at least one IP or DNS SAN entry');
  }

  const sanEntries: Buffer[] = [
    ...sanDns.map((host) => encodeDnsSan(host)),
    ...sanIps.map((ip) => encodeIpSan(ip)),
  ];

  const notBefore = new Date(now.getTime() - FIVE_MINUTES_MS);
  const notAfter = new Date(now.getTime() + validityDays * ONE_DAY_MS);

  const extensions = derSequence([
    // BasicConstraints: CA=FALSE
    encodeExtension(OID_BASIC_CONSTRAINTS, derSequence([]), true),
    // KeyUsage: digitalSignature (bit 0) | keyEncipherment (bit 2) => 0xA0, 5 unused bits
    encodeExtension(OID_KEY_USAGE, derBitString(Buffer.from([0xa0]), 5), true),
    // ExtendedKeyUsage: id-kp-serverAuth
    encodeExtension(OID_EXT_KEY_USAGE, derSequence([derOid(OID_SERVER_AUTH)]), false),
    // SubjectKeyIdentifier
    encodeExtension(OID_SUBJECT_KEY_IDENTIFIER, derOctetString(leafSki), false),
    // AuthorityKeyIdentifier: keyIdentifier [0] IMPLICIT OCTET STRING
    encodeExtension(
      OID_AUTHORITY_KEY_IDENTIFIER,
      derSequence([derContextImplicit(0, caSki)]),
      false
    ),
    // SubjectAltName
    encodeExtension(OID_SUBJECT_ALT_NAME, derSequence(sanEntries), false),
  ]);

  const tbsCert = derSequence([
    derContextExplicit(0, derInteger(2)), // v3
    derInteger(serial),
    derSequence([derOid(OID_ECDSA_WITH_SHA256)]),
    issuer,
    derSequence([derTime(notBefore), derTime(notAfter)]),
    subject,
    spkiDer,
    derContextExplicit(3, extensions),
  ]);

  const certDer = signCertificate(tbsCert, caKey);
  const certPem = derToPem(certDer, 'CERTIFICATE');
  const keyPem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  // Verify signature chain and SAN matching immediately via Node X509Certificate.
  const parsedLeaf = new crypto.X509Certificate(certPem);
  if (!parsedLeaf.verify(caCert.publicKey)) {
    throw new Error('Generated leaf certificate failed CA signature verification');
  }
  if (!parsedLeaf.checkIssued(caCert)) {
    throw new Error('Generated leaf certificate issuer does not match CA subject');
  }
  for (const ip of sanIps) {
    const stripped = ip.replace(/^\[|\]$/g, '');
    if (!parsedLeaf.checkIP(stripped)) {
      throw new Error(`Generated leaf certificate failed IP SAN check for ${stripped}`);
    }
  }
  for (const host of sanDns) {
    if (!parsedLeaf.checkHost(host)) {
      throw new Error(`Generated leaf certificate failed DNS SAN check for ${host}`);
    }
  }

  return {
    certPem,
    keyPem,
    fullchainPem: `${certPem}${options.caCertPem}`,
    serialHex: serial.toString('hex'),
    sanIps,
    sanDns,
    notAfterIso: notAfter.toISOString(),
  };
}
