/**
 * Canonical external addresses for LodyNest and its upstream foundation Lody.
 *
 * Kept pure (no browser/Vite globals) so both the Web/Electron renderers and
 * Node unit tests share a single source of truth, and so upstream Lody links
 * always point to `https://lody.ai` / `https://github.com/LodyAI/Lody` even
 * when the SPA is served from a private self-hosted LodyNest origin.
 */

export const LODYNEST_REPO_URL = 'https://github.com/snwct/LodyNest';
export const LODYNEST_RELEASES_URL = 'https://github.com/snwct/LodyNest/releases';
export const LODYNEST_SELFHOST_DOCS_URL =
  'https://github.com/snwct/LodyNest/blob/main/lodynest/README.md';
export const LODYNEST_ISSUES_URL = 'https://github.com/snwct/LodyNest/issues';
export const LODYNEST_DOCKER_URL = 'https://github.com/snwct/LodyNest/pkgs/container/lodynest';

export const LODY_UPSTREAM_ORIGIN = 'https://lody.ai';
export const LODY_UPSTREAM_REPO_URL = 'https://github.com/LodyAI/Lody';
export const LODY_UPSTREAM_LICENSE_URL = 'https://github.com/LodyAI/Lody/blob/main/LICENSE';
export const LODY_UPSTREAM_DISCORD_URL = 'https://discord.gg/E8mZtMu38s';

const TRADITIONAL_CHINESE_SUBTAGS = new Set(['hant', 'tw', 'hk', 'mo']);

const LOCALE_PREFIX_BY_BASE: Record<string, string> = {
  en: '',
  ja: '/ja',
  ko: '/ko',
  es: '/es',
  fr: '/fr',
  ru: '/ru',
};

/**
 * Mirrors `@lody/shared/language`'s `toSiteLocalePrefix` without requiring a
 * workspace alias so unit tests can import this module directly in Node.
 */
export function resolveLodySiteLocalePrefix(language: string | null | undefined): string {
  if (typeof language !== 'string') return '';
  const normalized = language.trim().toLowerCase();
  if (!normalized) return '';
  const parts = normalized.split(/[-_]/).filter(Boolean);
  const base = parts[0];
  if (!base) return '';
  if (base === 'zh') {
    for (let index = 1; index < parts.length; index++) {
      if (TRADITIONAL_CHINESE_SUBTAGS.has(parts[index]!)) {
        return '/zh-hant';
      }
    }
    return '/zh';
  }
  return LOCALE_PREFIX_BY_BASE[base] ?? '';
}

export function getLodyUpstreamWebsiteUrl(language: string | null | undefined): string {
  const prefix = resolveLodySiteLocalePrefix(language);
  return prefix ? `${LODY_UPSTREAM_ORIGIN}${prefix}/` : `${LODY_UPSTREAM_ORIGIN}/`;
}

export function getLodyUpstreamDocsUrl(language: string | null | undefined): string {
  const prefix = resolveLodySiteLocalePrefix(language);
  return `${LODY_UPSTREAM_ORIGIN}${prefix}/docs/`;
}

export function getLodyUpstreamDownloadUrl(language: string | null | undefined): string {
  const prefix = resolveLodySiteLocalePrefix(language);
  return `${LODY_UPSTREAM_ORIGIN}${prefix}/download`;
}

export interface AboutLinksBundle {
  lodyNest: {
    repo: string;
    releases: string;
    docs: string;
    issues: string;
    docker: string;
  };
  lodyUpstream: {
    website: string;
    repo: string;
    docs: string;
    download: string;
    license: string;
    discord: string;
  };
}

export function buildLodyNestAboutLinks(language: string | null | undefined): AboutLinksBundle {
  return {
    lodyNest: {
      repo: LODYNEST_REPO_URL,
      releases: LODYNEST_RELEASES_URL,
      docs: LODYNEST_SELFHOST_DOCS_URL,
      issues: LODYNEST_ISSUES_URL,
      docker: LODYNEST_DOCKER_URL,
    },
    lodyUpstream: {
      website: getLodyUpstreamWebsiteUrl(language),
      repo: LODY_UPSTREAM_REPO_URL,
      docs: getLodyUpstreamDocsUrl(language),
      download: getLodyUpstreamDownloadUrl(language),
      license: LODY_UPSTREAM_LICENSE_URL,
      discord: LODY_UPSTREAM_DISCORD_URL,
    },
  };
}
