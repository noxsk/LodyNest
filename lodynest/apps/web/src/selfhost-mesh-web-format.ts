/**
 * Pure presentation & validation helpers for the LodyNest Web (HTTPS) settings panel.
 * Kept DOM/React-free so both browser bundles and Node unit tests import it directly.
 */

export type WebSessionDeviceKind = 'desktop' | 'mobile' | 'unknown';

export interface ParsedWebSessionClient {
  /** Human-friendly label such as "Chrome · macOS" or "Safari · iOS". */
  label: string;
  browser: string | null;
  os: string | null;
  deviceKind: WebSessionDeviceKind;
}

/**
 * Validates whether a non-empty Passkey RP ID candidate is invalid (IP literal,
 * URL with scheme/path/port, wildcard, or malformed hostname) matching backend
 * `isValidWebAuthnRpId` rules so the settings form gives immediate feedback.
 */
export function isInvalidPasskeyRpIdInput(raw: string): boolean {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return false;
  if (cleaned.length > 253) return true;
  if (
    cleaned.includes(':') ||
    cleaned.includes('/') ||
    cleaned.includes('*') ||
    /\s/.test(cleaned)
  ) {
    return true;
  }
  if (cleaned === 'localhost') return false;
  if (cleaned.startsWith('.') || cleaned.endsWith('.') || cleaned.includes('..')) {
    return true;
  }
  const labels = cleaned.split('.');
  if (
    labels.length >= 1 &&
    labels.length <= 4 &&
    labels.every((p) => /^(?:0x[0-9a-f]+|0[0-7]*|\d+)$/.test(p))
  ) {
    return true;
  }
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return true;
  }
  const lastLabel = labels[labels.length - 1]!;
  if (/^(?:0x[0-9a-f]+|\d+)$/.test(lastLabel)) {
    return true;
  }
  return false;
}

/**
 * Parses a raw HTTP User-Agent header into a concise, readable browser + OS pair
 * so active Web sessions never render ugly truncated Mozilla/5.0 strings.
 */
export function parseWebSessionUserAgent(rawUa: string | null | undefined): ParsedWebSessionClient {
  const ua = (rawUa ?? '').trim();
  if (!ua) {
    return { label: 'Browser', browser: null, os: null, deviceKind: 'unknown' };
  }

  let os: string | null = null;
  let deviceKind: WebSessionDeviceKind = 'unknown';

  if (/iPad|Macintosh.*Mobile/i.test(ua)) {
    os = 'iPadOS';
    deviceKind = 'mobile';
  } else if (/iPhone|iPod/i.test(ua)) {
    os = 'iOS';
    deviceKind = 'mobile';
  } else if (/Android/i.test(ua)) {
    os = 'Android';
    deviceKind = 'mobile';
  } else if (/Windows NT|Win64|WOW64/i.test(ua)) {
    os = 'Windows';
    deviceKind = 'desktop';
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    os = 'macOS';
    deviceKind = 'desktop';
  } else if (/CrOS/i.test(ua)) {
    os = 'ChromeOS';
    deviceKind = 'desktop';
  } else if (/Linux/i.test(ua)) {
    os = 'Linux';
    deviceKind = 'desktop';
  }

  let browser: string | null = null;
  if (/Edg(?:A|iOS)?\//i.test(ua)) {
    browser = 'Edge';
  } else if (/OPR\/|Opera\//i.test(ua)) {
    browser = 'Opera';
  } else if (/Vivaldi\//i.test(ua)) {
    browser = 'Vivaldi';
  } else if (/Brave\//i.test(ua)) {
    browser = 'Brave';
  } else if (/Firefox\/|FxiOS\//i.test(ua)) {
    browser = 'Firefox';
  } else if (/Chrome\/|CriOS\/|Chromium\//i.test(ua)) {
    browser = 'Chrome';
  } else if (/Safari\//i.test(ua) && /Version\/|iPhone|iPad|Macintosh/i.test(ua)) {
    browser = 'Safari';
  }

  if (browser && os) {
    return { label: `${browser} · ${os}`, browser, os, deviceKind };
  }
  if (browser) {
    return { label: browser, browser, os: null, deviceKind };
  }
  if (os) {
    return { label: os, browser: null, os, deviceKind };
  }

  // Fallback for non-browser clients (e.g. curl/8.7.1)
  const compact = ua.length > 44 ? `${ua.slice(0, 44).trimEnd()}…` : ua;
  return { label: compact, browser: null, os: null, deviceKind: 'unknown' };
}

/**
 * Formats an epoch millisecond timestamp concisely: HH:MM if on the same local day
 * as `nowMs`, otherwise MM-DD HH:MM.
 */
export function formatWebSessionTimestamp(
  epochMs: number | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!epochMs || !Number.isFinite(epochMs) || epochMs <= 0) return '';
  const dt = new Date(epochMs);
  const now = new Date(nowMs);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  if (sameDay) {
    return `${hh}:${mm}`;
  }
  const month = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${month}-${day} ${hh}:${mm}`;
}

/**
 * Shortens a long filesystem path for compact inline display while preserving the
 * filename and immediate parent directory.
 */
export function formatCompactFilePath(filePath: string | null | undefined, maxLen = 48): string {
  const trimmed = (filePath ?? '').trim();
  if (!trimmed || trimmed.length <= maxLen) return trimmed;
  const sep = trimmed.includes('\\') ? '\\' : '/';
  const parts = trimmed.split(sep).filter(Boolean);
  if (parts.length >= 2) {
    const tail = `${parts[parts.length - 2]}${sep}${parts[parts.length - 1]}`;
    if (tail.length + 2 <= maxLen) {
      return `…${sep}${tail}`;
    }
  }
  return `…${trimmed.slice(-(maxLen - 1))}`;
}
