import crypto from 'node:crypto';
import { computeCertSpkiFingerprint } from './fingerprint.ts';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function deterministicUuid(seed: string): string {
  const hash = crypto.createHash('sha256').update(seed).digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ]
    .join('-')
    .toUpperCase();
}

/**
 * Generates an Apple Configuration Profile (`.mobileconfig`) that installs the
 * LodyNest Private Root CA on macOS / iOS / iPadOS with one tap.
 */
export function generateAppleMobileConfig(options: {
  caCertPem: string;
  serverLabel: string;
}): string {
  const cert = new crypto.X509Certificate(options.caCertPem);
  const fp = computeCertSpkiFingerprint(options.caCertPem);
  const certBase64 = cert.raw.toString('base64');
  const shortId = fp.hex.slice(0, 12);
  const rootUuid = deterministicUuid(`lodynest-profile:${fp.hex}`);
  const certUuid = deterministicUuid(`lodynest-root-ca:${fp.hex}`);
  const label = escapeXml(options.serverLabel);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key>
      <string>lodynest-root-ca-${shortId}.cer</string>
      <key>PayloadContent</key>
      <data>${certBase64}</data>
      <key>PayloadDescription</key>
      <string>Trusts the LodyNest private Root CA (SPKI: ${fp.humanCode}).</string>
      <key>PayloadDisplayName</key>
      <string>LodyNest Root CA (${label})</string>
      <key>PayloadIdentifier</key>
      <string>org.lodynest.ca.${shortId}</string>
      <key>PayloadType</key>
      <string>com.apple.security.root</string>
      <key>PayloadUUID</key>
      <string>${certUuid}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Installs the private Root CA for LodyNest server ${label}. Verify SPKI fingerprint ${fp.humanCode} against your server terminal before trusting.</string>
  <key>PayloadDisplayName</key>
  <string>LodyNest Server Trust (${label})</string>
  <key>PayloadIdentifier</key>
  <string>org.lodynest.profile.${shortId}</string>
  <key>PayloadOrganization</key>
  <string>LodyNest Self-Hosted</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${rootUuid}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}
