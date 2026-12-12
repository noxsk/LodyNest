import React, { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Code2,
  Download,
  Globe,
  Layers,
  Scale,
  Users,
} from 'lucide-react';
import * as stylex from '@stylexjs/stylex';
import { colors, shadow } from '@lody/ui/tokens/colors.stylex';
import {
  corner,
  duration,
  ease,
  focus,
  radius,
  space,
  text as uiText,
} from '@lody/ui/tokens/scales.stylex';
import { Button } from '@lody/ui/button';
import { Spinner } from '@lody/ui/spinner';
import type { ElectronUpdaterPhase } from '@lody/shared';
import { EarlyAccessSection } from '@lody-upstream/components/settings/about-setting';
import { BetaFeaturesSection } from '@/components/settings/beta-features-setting';
import { CompactLinkRow, CompactRow, CompactSection } from '@/components/settings/compact-layout';
import { settingContainerClass } from '@/components/settings';
import { OpenSourceAttributionsDialog } from '@/components/settings/open-source-attributions-dialog';
import { JoinCommunityDialog } from '@/components/settings/join-community-dialog';
import { UsageSharingRow } from '@/components/settings/usage-sharing-row';
import { SyncDiagnosticsRow } from '@/components/settings/sync-diagnostics-row';
import { useElectronUpdaterState } from '@/hooks/use-electron-updater-state';
import { useIsMobile } from '@/hooks/use-mobile';
import { collectClientBuildInfo } from '@/lib/client-build-info';
import { getIpcServices } from '@/lib/electron-ipc-client';
import { openExternalUrl } from '@/lib/native-browser';
import { LODY_APP_INFO_UPDATED_EVENT, readNativeAppInfo } from '@/lib/native-app-info';
import lodyUpstreamIconUrl from '@/assets/lody-icon.png';
import lodyNestIconUrl from '../../../assets/icons/icon.png';
import { buildLodyNestAboutLinks } from './selfhost-about-links';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';
import { LodyNestMeshSettingsBody } from './selfhost-mesh-setting';

ensureLodyNestI18nOverlay();

export { EarlyAccessSection };

const buildInfo = collectClientBuildInfo();
const BUILD_DATE = buildInfo.buildDate ?? 'development';
const GIT_COMMIT = buildInfo.build ?? 'unknown';
const OSS_GIT_COMMIT = buildInfo.ossCommit ?? null;
const RELEASE_CHANNEL = buildInfo.releaseChannel ?? null;
const APP_VERSION = buildInfo.appVersion || null;

const MONO = 'var(--font-mono, ui-monospace, monospace)';
const DEVELOPER_MODE_REVEAL_TAPS = 7;

const styles = stylex.create({
  value: {
    fontSize: uiText.footnoteSize,
    fontFamily: MONO,
    color: colors.secondaryLabel,
  },
  commitTrigger: {
    borderWidth: 0,
    padding: 0,
    margin: 0,
    backgroundColor: 'transparent',
    fontFamily: MONO,
    fontSize: uiText.footnoteSize,
    color: colors.secondaryLabel,
    cursor: 'default',
  },
  facts: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: space[1.5],
    rowGap: '2px',
  },
  status: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1],
    fontSize: uiText.footnoteSize,
    color: colors.secondaryLabel,
  },
  statusError: {
    color: colors.destructive,
  },
  statusIcon: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
  },
  statusIconSuccess: {
    color: colors.success,
  },
  icon: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
  },
  linkMark: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
    color: colors.tertiaryLabel,
  },
  appIconFrame: {
    width: '32px',
    height: '32px',
    borderRadius: radius.small,
    cornerShape: corner.shape,
    overflow: 'hidden',
    flexShrink: 0,
    boxShadow: shadow.card,
  },
  appIconImg: {
    width: '100%',
    height: '100%',
    display: 'block',
    objectFit: 'cover',
  },
  // Prominent upstream attribution banner indicating LodyNest depends on Lody.
  upstreamBanner: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[3],
    padding: '20px',
    borderRadius: radius.large,
    cornerShape: corner.shape,
    borderWidth: '1.5px',
    borderStyle: 'solid',
    borderColor: `color-mix(in oklab, #14b8a6 34%, ${colors.separator})`,
    backgroundColor: colors.elevatedBackground,
    backgroundImage:
      'linear-gradient(135deg, color-mix(in oklab, #14b8a6 9%, transparent), color-mix(in oklab, #2563eb 7%, transparent))',
    boxShadow: shadow.card,
  },
  upstreamTopRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[3],
  },
  brandRelation: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[2],
    flexWrap: 'wrap',
  },
  brandPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    paddingInline: space[2],
    paddingBlock: '5px',
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    backgroundColor: colors.background,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    fontSize: uiText.subheadlineSize,
    fontWeight: 600,
    color: colors.label,
  },
  brandPillIcon: {
    width: '22px',
    height: '22px',
    borderRadius: radius.mini,
    overflow: 'hidden',
    flexShrink: 0,
    display: 'block',
    objectFit: 'cover',
  },
  brandPillLodyIcon: {
    width: '22px',
    height: '22px',
    flexShrink: 0,
    display: 'block',
    objectFit: 'contain',
  },
  dependsConnector: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1],
    paddingInline: space[2],
    paddingBlock: '3px',
    borderRadius: radius.full,
    cornerShape: corner.round,
    backgroundColor: `color-mix(in oklab, #14b8a6 16%, transparent)`,
    color: `color-mix(in oklab, #0f766e 72%, ${colors.label})`,
    fontSize: uiText.captionSize,
    fontWeight: 600,
    whiteSpace: 'nowrap',
  },
  dependsArrowIcon: {
    width: '12px',
    height: '12px',
    flexShrink: 0,
  },
  upstreamBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1],
    paddingInline: space[2],
    paddingBlock: '4px',
    borderRadius: radius.full,
    cornerShape: corner.round,
    backgroundColor: `color-mix(in oklab, ${colors.label} 6%, transparent)`,
    color: colors.secondaryLabel,
    fontSize: uiText.captionSize,
    fontWeight: 600,
    letterSpacing: '0.01em',
    whiteSpace: 'nowrap',
  },
  upstreamCopy: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[1.5],
  },
  upstreamTitle: {
    margin: 0,
    fontSize: uiText.titleSize,
    lineHeight: uiText.titleLeading,
    fontWeight: 650,
    color: colors.label,
    letterSpacing: '-0.015em',
  },
  upstreamDescription: {
    margin: 0,
    fontSize: uiText.subheadlineSize,
    lineHeight: '20px',
    color: colors.secondaryLabel,
  },
  upstreamLinksBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[2],
    paddingTop: space[3],
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: `color-mix(in oklab, ${colors.separator} 80%, transparent)`,
  },
  upstreamLinksHeading: {
    margin: 0,
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    fontWeight: 600,
    color: colors.secondaryLabel,
    letterSpacing: '0.02em',
  },
  upstreamLinksGrid: {
    display: 'grid',
    gridTemplateColumns: {
      default: 'minmax(0, 1fr)',
      '@media (min-width: 520px)': 'repeat(2, minmax(0, 1fr))',
    },
    gap: space[2],
  },
  upstreamLinkTile: {
    boxSizing: 'border-box',
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
    paddingInline: space[3],
    paddingBlock: '10px',
    margin: 0,
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: {
      default: `color-mix(in oklab, ${colors.background} 86%, transparent)`,
      ':hover': colors.hoverFill,
    },
    color: colors.label,
    fontFamily: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
    outlineStyle: 'none',
    boxShadow: {
      default: 'none',
      ':focus-visible': `0 0 0 ${focus.ringWidth} ${colors.accent}`,
    },
    transitionProperty: 'background-color, border-color, box-shadow',
    transitionDuration: duration.fast,
    transitionTimingFunction: ease.standard,
  },
  upstreamLinkLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: space[2],
    minWidth: 0,
    flex: 1,
  },
  upstreamLinkIconBox: {
    width: '28px',
    height: '28px',
    borderRadius: radius.small,
    cornerShape: corner.shape,
    backgroundColor: `color-mix(in oklab, ${colors.label} 5%, transparent)`,
    color: colors.secondaryLabel,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  upstreamLinkText: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1px',
    minWidth: 0,
  },
  upstreamLinkLabel: {
    fontSize: uiText.subheadlineSize,
    lineHeight: uiText.subheadlineLeading,
    fontWeight: 500,
    color: colors.label,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  upstreamLinkHost: {
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    fontFamily: MONO,
    color: colors.secondaryLabel,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  mobileServerWrap: {
    marginTop: space[2],
  },
});

function formatBuildDate(isoDate: string): string {
  if (isoDate === 'development') {
    return isoDate;
  }
  try {
    return new Date(isoDate).toLocaleString();
  } catch {
    return isoDate;
  }
}

function readNativeAppVersion(): string | null {
  try {
    const version = readNativeAppInfo().version;
    return typeof version === 'string' && version.trim().length > 0 ? version : null;
  } catch {
    return null;
  }
}

function UpdateStatusText({
  phase,
  percent,
  t,
}: {
  phase: ElectronUpdaterPhase;
  percent?: number;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  if (phase === 'up_to_date') {
    return (
      <span {...stylex.props(styles.status)}>
        <CheckCircle2 {...stylex.props(styles.statusIcon, styles.statusIconSuccess)} />
        {t('settings.about.upToDate')}
      </span>
    );
  }

  if (phase === 'error') {
    return (
      <span {...stylex.props(styles.status, styles.statusError)}>
        <AlertCircle {...stylex.props(styles.statusIcon)} />
        {t('settings.about.updateError')}
      </span>
    );
  }

  if (phase === 'downloading') {
    const p = percent != null ? Math.round(percent) : 0;
    return (
      <span {...stylex.props(styles.status)}>
        <Spinner size="small" />
        {t('settings.about.downloading', { percent: String(p) })}
      </span>
    );
  }

  if (phase === 'disabled') {
    return <span {...stylex.props(styles.status)}>{t('settings.about.updaterDisabled')}</span>;
  }

  return null;
}

function DefaultLinkHandlerSetting() {
  const { t } = useTranslation();
  const [isDefault, setIsDefault] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [app] = useState(() => getIpcServices()?.app);

  useEffect(() => {
    if (!app) return undefined;
    let disposed = false;
    const refresh = () =>
      void app
        .getDefaultLinkHandler()
        .then((state) => {
          if (!disposed) setIsDefault(state.isDefault);
        })
        .catch(() => {
          if (!disposed) setIsDefault(false);
        });
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.removeEventListener('focus', refresh);
    };
  }, [app]);

  if (!app) return null;

  return (
    <CompactRow
      label={t('settings.about.defaultLinkHandler', 'Open LodyNest / Lody links with this app')}
      helper={message ?? undefined}
      info={t(
        'deepLink.defaultHandlerHelp',
        'Choose which installed version opens links from other apps.'
      )}
    >
      <Button
        size="small"
        variant="secondary"
        disabled={pending || isDefault === true}
        onClick={() => {
          setPending(true);
          void app
            .setDefaultLinkHandler()
            .then((state) => {
              setIsDefault(state.isDefault);
              setMessage(
                state.isDefault
                  ? null
                  : t(
                      'deepLink.defaultHandlerPending',
                      'If prompted, confirm your choice in system settings.'
                    )
              );
            })
            .catch(() =>
              setMessage(
                t(
                  'deepLink.defaultHandlerFailed',
                  'Unable to change the default app. Choose it in system settings.'
                )
              )
            )
            .finally(() => setPending(false));
        }}
      >
        {isDefault
          ? t('deepLink.defaultHandlerActive', 'Default app')
          : t('deepLink.makeDefault', 'Set as default')}
      </Button>
    </CompactRow>
  );
}

/**
 * LodyNest Settings -> About view.
 *
 * Points primary product metadata & links to LodyNest, highlights a prominent
 * upstream dependency callout declaring that LodyNest is built on Lody with
 * direct links to Lody's official site, repository, docs, downloads, community,
 * and license, and preserves all upstream updater, attribution, developer-mode,
 * Early Access, and Beta feature controls.
 */
export function AboutSettingsComponent() {
  ensureLodyNestI18nOverlay();
  const { t, i18n } = useTranslation();
  const updaterState = useElectronUpdaterState();
  const isMobile = useIsMobile();
  const [isInstalling, setIsInstalling] = useState(false);
  const [developerModeRevealed, setDeveloperModeRevealed] = useState(false);
  const [revealTaps, setRevealTaps] = useState(0);
  const [communityOpen, setCommunityOpen] = useState(false);
  const [nativeAppVersion, setNativeAppVersion] = useState<string | null>(() =>
    readNativeAppVersion()
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const updateVersion = () => setNativeAppVersion(readNativeAppVersion());
    updateVersion();
    window.addEventListener(LODY_APP_INFO_UPDATED_EVENT, updateVersion);
    return () => {
      window.removeEventListener(LODY_APP_INFO_UPDATED_EVENT, updateVersion);
    };
  }, []);

  const links = buildLodyNestAboutLinks(i18n.resolvedLanguage ?? i18n.language);

  const openUrl = useCallback((url: string) => {
    void openExternalUrl(url);
  }, []);

  const handleCheckForUpdates = useCallback(async () => {
    if (!getIpcServices()) return;
    await getIpcServices()!.updater.checkForUpdates();
  }, []);

  const handleQuitAndInstall = useCallback(async () => {
    if (!getIpcServices()) return;
    setIsInstalling(true);
    const result = await getIpcServices()!.updater.quitAndInstall();
    if (!result.ok) {
      setIsInstalling(false);
    }
  }, []);

  const handleCommitTap = useCallback(() => {
    setRevealTaps((count) => {
      const next = count + 1;
      if (next >= DEVELOPER_MODE_REVEAL_TAPS) {
        setDeveloperModeRevealed(true);
      }
      return next;
    });
  }, []);

  const phase = updaterState?.phase;
  const isChecking = phase === 'checking';
  const isDownloaded = phase === 'downloaded';
  const showStatus =
    phase === 'up_to_date' || phase === 'error' || phase === 'downloading' || phase === 'disabled';
  const displayVersion = nativeAppVersion ?? updaterState?.currentVersion ?? APP_VERSION;

  const buildFacts: ReactNode[] = [
    ...(RELEASE_CHANNEL !== null ? [t(`settings.about.channel.${RELEASE_CHANNEL}`)] : []),
    t('settings.about.builtAt', 'Built {{date}}', { date: formatBuildDate(BUILD_DATE) }),
    <button
      key="commit"
      type="button"
      onClick={handleCommitTap}
      title={GIT_COMMIT}
      {...stylex.props(styles.commitTrigger)}
    >
      {GIT_COMMIT.slice(0, 8)}
    </button>,
    ...(OSS_GIT_COMMIT !== null
      ? [
          <span key="oss" title={OSS_GIT_COMMIT}>
            {t('settings.about.ossCommitShort', 'Open source')}{' '}
            <span {...stylex.props(styles.value)}>{OSS_GIT_COMMIT.slice(0, 8)}</span>
          </span>,
        ]
      : []),
  ];

  const lodyLinks: Array<{
    id: string;
    label: string;
    host: string;
    icon: ReactNode;
    onClick: () => void;
    kind: 'external' | 'dialog';
  }> = [
    {
      id: 'lody-website',
      label: t('settings.about.lodyWebsite', 'Lody Website'),
      host: 'lody.ai',
      icon: <Globe {...stylex.props(styles.icon)} aria-hidden="true" />,
      onClick: () => openUrl(links.lodyUpstream.website),
      kind: 'external',
    },
    {
      id: 'lody-repo',
      label: t('settings.about.lodyRepo', 'Lody GitHub'),
      host: 'github.com/LodyAI/Lody',
      icon: <Code2 {...stylex.props(styles.icon)} aria-hidden="true" />,
      onClick: () => openUrl(links.lodyUpstream.repo),
      kind: 'external',
    },
    {
      id: 'lody-docs',
      label: t('settings.about.lodyDocs', 'Lody Docs'),
      host: 'lody.ai/docs',
      icon: <BookOpen {...stylex.props(styles.icon)} aria-hidden="true" />,
      onClick: () => openUrl(links.lodyUpstream.docs),
      kind: 'external',
    },
    {
      id: 'lody-download',
      label: t('settings.about.lodyDownload', 'Official Lody Download'),
      host: 'lody.ai/download',
      icon: <Download {...stylex.props(styles.icon)} aria-hidden="true" />,
      onClick: () => openUrl(links.lodyUpstream.download),
      kind: 'external',
    },
    {
      id: 'lody-community',
      label: t('settings.about.lodyCommunity', 'Lody Community'),
      host: t('settings.about.lodyCommunityDetail', 'Discord & Feishu'),
      icon: <Users {...stylex.props(styles.icon)} aria-hidden="true" />,
      onClick: () => setCommunityOpen(true),
      kind: 'dialog',
    },
    {
      id: 'lody-license',
      label: t('settings.about.upstreamLicense', 'Apache-2.0'),
      host: 'LodyAI/Lody/LICENSE',
      icon: <Scale {...stylex.props(styles.icon)} aria-hidden="true" />,
      onClick: () => openUrl(links.lodyUpstream.license),
      kind: 'external',
    },
  ];

  return (
    <div className={settingContainerClass} data-lodynest-about-settings="true">
      {/* 1. LodyNest application identity, build facts, default link handler, and updater */}
      <CompactSection>
        <DefaultLinkHandlerSetting />
        <CompactRow
          leading={
            <span {...stylex.props(styles.appIconFrame)}>
              <img src={lodyNestIconUrl} alt="LodyNest" {...stylex.props(styles.appIconImg)} />
            </span>
          }
          label={
            displayVersion
              ? t('settings.about.lodyNestVersionLine', 'LodyNest {{version}}', {
                  version: displayVersion,
                })
              : 'LodyNest'
          }
          helper={
            <span {...stylex.props(styles.facts)}>
              {buildFacts.map((fact, index) => (
                <Fragment key={index}>
                  {index > 0 ? <span aria-hidden="true">·</span> : null}
                  {fact}
                </Fragment>
              ))}
            </span>
          }
        >
          {updaterState && phase !== 'disabled' ? (
            <>
              {showStatus && (
                <UpdateStatusText phase={phase} percent={updaterState.percent} t={t} />
              )}
              {isDownloaded && updaterState.error && (
                <span
                  {...stylex.props(styles.status, styles.statusError)}
                  title={updaterState.error}
                >
                  <AlertCircle {...stylex.props(styles.statusIcon)} />
                  {t('settings.about.updateError')}
                </span>
              )}
              {isDownloaded ? (
                <>
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={() => {
                      void handleCheckForUpdates();
                    }}
                    disabled={isChecking || isInstalling}
                  >
                    {t('settings.about.checkForUpdates')}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      void handleQuitAndInstall();
                    }}
                    disabled={isInstalling}
                  >
                    {isInstalling ? (
                      <Spinner size="small" />
                    ) : (
                      <Download {...stylex.props(styles.icon)} />
                    )}
                    {t('settings.about.updateAndRestart')}
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  size="small"
                  onClick={() => {
                    void handleCheckForUpdates();
                  }}
                  disabled={isChecking || phase === 'downloading'}
                >
                  {isChecking && <Spinner size="small" />}
                  {t('settings.about.checkForUpdates')}
                </Button>
              )}
            </>
          ) : null}
        </CompactRow>
      </CompactSection>

      {/* 2. Prominent callout explicitly declaring that LodyNest depends on Lody, with Lody's official links */}
      <section
        data-lodynest-upstream-dependency="true"
        {...stylex.props(styles.upstreamBanner)}
      >
        <div {...stylex.props(styles.upstreamTopRow)}>
          <div {...stylex.props(styles.brandRelation)}>
            <span {...stylex.props(styles.brandPill)}>
              <img
                src={lodyNestIconUrl}
                alt="LodyNest"
                {...stylex.props(styles.brandPillIcon)}
              />
              <span>LodyNest</span>
            </span>
            <span {...stylex.props(styles.dependsConnector)}>
              <span>{t('settings.about.dependsOnShort', 'depends on')}</span>
              <ArrowRight {...stylex.props(styles.dependsArrowIcon)} aria-hidden="true" />
            </span>
            <span {...stylex.props(styles.brandPill)}>
              <img
                src={lodyUpstreamIconUrl}
                alt="Lody"
                {...stylex.props(styles.brandPillLodyIcon)}
              />
              <span>Lody</span>
            </span>
          </div>
          <span {...stylex.props(styles.upstreamBadge)}>
            <Layers {...stylex.props(styles.dependsArrowIcon)} aria-hidden="true" />
            {t('settings.about.upstreamBadge', 'Upstream Open-Source Dependency')}
          </span>
        </div>

        <div {...stylex.props(styles.upstreamCopy)}>
          <h3 {...stylex.props(styles.upstreamTitle)}>
            {t('settings.about.upstreamTitle', 'LodyNest is built on and depends on Lody')}
          </h3>
          <p {...stylex.props(styles.upstreamDescription)}>
            {t(
              'settings.about.upstreamDescription',
              'LodyNest relies on the open-source Lody (LodyAI/Lody) workspace UI, ACP coding-agent runtime, Loro CRDT sync engine, and end-to-end encryption protocol, adding a private self-hosted sync server and multi-device interconnection without modifying upstream source files. Sincere thanks to the Lody team and contributors.'
            )}
          </p>
        </div>

        <div {...stylex.props(styles.upstreamLinksBlock)}>
          <p {...stylex.props(styles.upstreamLinksHeading)}>
            {t('settings.about.upstreamLinksHeading', 'Lody Official Links & Resources')}
          </p>
          <div {...stylex.props(styles.upstreamLinksGrid)}>
            {lodyLinks.map((item) => (
              <button
                key={item.id}
                type="button"
                data-about-link={item.id}
                onClick={item.onClick}
                {...stylex.props(styles.upstreamLinkTile)}
              >
                <span {...stylex.props(styles.upstreamLinkLeft)}>
                  <span {...stylex.props(styles.upstreamLinkIconBox)}>{item.icon}</span>
                  <span {...stylex.props(styles.upstreamLinkText)}>
                    <span {...stylex.props(styles.upstreamLinkLabel)}>{item.label}</span>
                    <span {...stylex.props(styles.upstreamLinkHost)}>{item.host}</span>
                  </span>
                </span>
                {item.kind === 'dialog' ? (
                  <ChevronRight {...stylex.props(styles.linkMark)} aria-hidden="true" />
                ) : (
                  <ArrowUpRight {...stylex.props(styles.linkMark)} aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 3. LodyNest official addresses, releases, self-hosting docs, issues, and open-source attributions */}
      <CompactSection title={t('settings.about.lodyNestSection', 'LodyNest')}>
        <CompactLinkRow
          data-about-link="lodynest-repo"
          label={t('settings.about.lodyNestRepo', 'LodyNest GitHub Repository')}
          detail="github.com/snwct/LodyNest"
          onClick={() => openUrl(links.lodyNest.repo)}
        />
        <CompactRow label={t('settings.about.lodyNestDownloads', 'Download LodyNest')}>
          <Button
            data-about-link="lodynest-releases"
            variant="ghost"
            size="small"
            onClick={() => openUrl(links.lodyNest.releases)}
          >
            {t('settings.about.lodyNestReleases', 'Releases')}
            <ArrowUpRight {...stylex.props(styles.linkMark)} aria-hidden="true" />
          </Button>
          <Button
            data-about-link="lodynest-docker"
            variant="ghost"
            size="small"
            onClick={() => openUrl(links.lodyNest.docker)}
          >
            {t('settings.about.lodyNestDocker', 'Docker')}
            <ArrowUpRight {...stylex.props(styles.linkMark)} aria-hidden="true" />
          </Button>
        </CompactRow>
        <CompactLinkRow
          data-about-link="lodynest-docs"
          label={t('settings.about.lodyNestDocs', 'Self-Hosting Guide')}
          detail="lodynest/README.md"
          onClick={() => openUrl(links.lodyNest.docs)}
        />
        <CompactLinkRow
          data-about-link="lodynest-issues"
          label={t('settings.about.lodyNestIssues', 'Issues & Feedback')}
          detail="github.com/snwct/LodyNest/issues"
          onClick={() => openUrl(links.lodyNest.issues)}
        />
        <OpenSourceAttributionsDialog
          trigger={
            <CompactLinkRow
              label={t('settings.about.openSourceAttributions', 'Open Source Licenses')}
              to="open"
            />
          }
          onTriggerDoubleClick={() => setDeveloperModeRevealed(true)}
        />
        <UsageSharingRow />
        <SyncDiagnosticsRow deploymentMode="lody-selfhost" />
      </CompactSection>

      {/* 4. Preserved upstream Early Access & Beta feature toggles */}
      <EarlyAccessSection
        developerModeRevealed={developerModeRevealed}
        onDeveloperModeOff={() => {
          setDeveloperModeRevealed(false);
          setRevealTaps(0);
        }}
      />
      <BetaFeaturesSection />

      {/* Mobile fallback: keep Mesh Network accessible where desktop sidebar tabs are hidden */}
      {isMobile ? (
        <div {...stylex.props(styles.mobileServerWrap)}>
          <LodyNestMeshSettingsBody />
        </div>
      ) : null}

      <JoinCommunityDialog open={communityOpen} onOpenChange={setCommunityOpen} />
    </div>
  );
}
