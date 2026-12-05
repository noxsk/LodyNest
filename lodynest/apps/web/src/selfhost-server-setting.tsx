import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Laptop,
  Play,
  Plus,
  RefreshCw,
  Server,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import * as stylex from '@stylexjs/stylex';
import { colors } from '@lody/ui/tokens/colors.stylex';
import {
  corner,
  duration,
  ease,
  radius,
  space,
  text as uiText,
} from '@lody/ui/tokens/scales.stylex';
import { Button } from '@lody/ui/button';
import { Input } from '@lody/ui/input';
import { Spinner } from '@lody/ui/spinner';
import { Switch } from '@lody/ui/switch';
import { CompactLinkRow, CompactRow, CompactSection } from '@/components/settings/compact-layout';
import { SettingsPageLead } from '@/components/settings/settings-page-header';
import { settingContainerClass } from '@/components/settings';
import {
  getDesktopBridge,
  type DesktopConnectionState,
  type DesktopHostEndpoint,
  type DesktopHostStateSnapshot,
} from './desktop-bridge';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';

ensureLodyNestI18nOverlay();

const MONO = 'var(--font-mono, ui-monospace, monospace)';
const WIDE = '@media (min-width: 640px)';

const styles = stylex.create({
  // Matches CliDaemonSetting (cli-daemon-setting.tsx) status dot + footnote text
  status: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    gap: space[1.5],
    whiteSpace: 'nowrap',
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
  },
  statusSuccessText: {
    color: colors.success,
    fontWeight: 500,
  },
  dot: {
    width: '6px',
    height: '6px',
    flexShrink: 0,
    borderRadius: radius.full,
    cornerShape: corner.round,
  },
  dotSuccess: { backgroundColor: colors.success },
  dotWarning: { backgroundColor: colors.warning },
  dotIdle: { backgroundColor: colors.tertiaryLabel },
  icon: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
  },
  iconSuccess: {
    color: colors.success,
  },
  // Matches settingsCatalog.glyph in surface.ts (subtle ink wash, no heavy border)
  glyph: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    borderRadius: radius.small,
    cornerShape: corner.shape,
    backgroundColor: `color-mix(in oklab, transparent, ${colors.label} 5%)`,
    color: colors.secondaryLabel,
  },
  glyphActive: {
    backgroundColor: `color-mix(in oklab, ${colors.success} 12%, transparent)`,
    color: colors.success,
  },
  // Matches GeneralSettingsComponent (general-setting.tsx) inline disclosure toggle
  disclosureToggle: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    alignSelf: 'flex-start',
    maxWidth: '100%',
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    fontFamily: 'inherit',
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    fontWeight: 500,
    color: { default: colors.secondaryLabel, ':hover': colors.label },
    cursor: 'pointer',
    outlineStyle: 'none',
  },
  disclosureChevron: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
    transitionProperty: 'transform',
    transitionDuration: duration.fast,
    transitionTimingFunction: ease.standard,
  },
  disclosureChevronOpen: {
    transform: 'rotate(90deg)',
  },
  disclosureMeta: {
    color: colors.tertiaryLabel,
    fontWeight: 400,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Matches GeneralSettingsComponent fixed-column input width on wide viewports
  fieldInput: {
    width: { default: '100%', [WIDE]: '220px' },
  },
  progressWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[1.5],
    marginTop: space[1],
    maxWidth: '280px',
  },
  progressTrack: {
    width: '100%',
    height: '3px',
    borderRadius: radius.full,
    cornerShape: corner.round,
    backgroundColor: colors.hoverFill,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: radius.full,
    cornerShape: corner.round,
    backgroundColor: colors.accent,
    transitionProperty: 'width',
    transitionDuration: duration.fast,
    transitionTimingFunction: ease.standard,
  },
  // Endpoint rows inside boxed CompactSection
  endpointRow: {
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[3],
    width: '100%',
    minWidth: 0,
    paddingInline: space[4],
    paddingBlock: space[2],
  },
  endpointLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: space[2],
    minWidth: 0,
    flex: 1,
  },
  kindTag: {
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    paddingInline: space[1.5],
    paddingBlock: '2px',
    borderRadius: radius.mini,
    backgroundColor: `color-mix(in oklab, transparent, ${colors.label} 6%)`,
    color: colors.secondaryLabel,
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    fontWeight: 500,
    whiteSpace: 'nowrap',
  },
  endpointOrigin: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    fontFamily: MONO,
    color: colors.label,
  },
  rowActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    flexShrink: 0,
  },
  mono: {
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    fontFamily: MONO,
    color: colors.secondaryLabel,
    overflowWrap: 'anywhere',
  },
  monoTruncate: {
    display: 'block',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    fontFamily: MONO,
    color: colors.secondaryLabel,
  },
  helperInline: {
    display: 'flex',
    alignItems: 'center',
    gap: space[1.5],
    maxWidth: '100%',
    minWidth: 0,
  },
  inviteList: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space[1.5],
    marginTop: space[1],
  },
  inviteChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    paddingInline: space[2],
    paddingBlock: '2px',
    borderRadius: radius.small,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: colors.secondaryBackground,
    fontSize: uiText.captionSize,
    fontFamily: MONO,
    color: colors.label,
  },
  inviteUsage: {
    color: colors.tertiaryLabel,
  },
  cliNoteRow: {
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    gap: space[1.5],
    paddingInline: space[4],
    paddingBlock: space[2],
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    color: colors.tertiaryLabel,
    fontFamily: MONO,
  },
  // Inline connect form inside boxed Connections card
  addForm: {
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: space[2],
    width: '100%',
    paddingInline: space[4],
    paddingBlock: space[3],
  },
  addFormRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    gap: space[2],
    alignItems: 'center',
  },
  errorText: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.destructive,
  },
  footerAttribution: {
    margin: 0,
    paddingTop: space[2],
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    color: colors.tertiaryLabel,
  },
});

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
    return true;
  } catch {
    return false;
  }
}

function getEndpointKindLabel(
  kind: DesktopHostEndpoint['kind'],
  t: (key: string, defaultValue: string) => string
): string {
  switch (kind) {
    case 'public':
      return t('settings.host.kind.public', 'Public');
    case 'tailscale':
      return t('settings.host.kind.tailscale', 'Tailscale');
    case 'lan':
      return t('settings.host.kind.lan', 'LAN');
    case 'local':
      return t('settings.host.kind.local', 'Local');
  }
}

/**
 * Reusable Server Management body built with native Lody settings primitives
 * (`CompactSection`, `CompactRow`, `CompactLinkRow`) so typography, spacing,
 * card elevation, and row rules match every other Lody settings page.
 */
export function LodyNestServerSettingsBody() {
  ensureLodyNestI18nOverlay();
  const { t } = useTranslation();
  const desktopBridge = getDesktopBridge();

  const [state, setState] = useState<DesktopConnectionState | null>(null);
  const [hostState, setHostState] = useState<DesktopHostStateSnapshot | null>(null);
  const [hostPortInput, setHostPortInput] = useState('8443');
  const [hostNameInput, setHostNameInput] = useState('');
  const [hostPublicInput, setHostPublicInput] = useState('');
  const [hostWithAgent, setHostWithAgent] = useState(true);
  const [hostAdvancedOpen, setHostAdvancedOpen] = useState(false);
  const [hostCredentialsOpen, setHostCredentialsOpen] = useState(false);
  const [hostBusy, setHostBusy] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [revealAdminPw, setRevealAdminPw] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [showAddForm, setShowAddForm] = useState(false);
  const [uri, setUri] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!desktopBridge) return;
    let cancelled = false;
    void desktopBridge
      .getState()
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch(() => {});

    if (desktopBridge.getHostState) {
      void desktopBridge
        .getHostState()
        .then((snap) => {
          if (cancelled) return;
          setHostState(snap);
          setHostPortInput(String(snap.preferences?.port ?? snap.port ?? 8443));
          setHostNameInput(snap.preferences?.name ?? (snap.initialized ? snap.serverName : ''));
          setHostPublicInput(snap.preferences?.publicHost ?? '');
          setHostWithAgent(snap.preferences?.withLocalAgent ?? true);
        })
        .catch(() => {});
    }

    const unsub = desktopBridge.onHostStateChange?.((snap) => {
      if (!cancelled) {
        setHostState(snap);
      }
    });

    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [desktopBridge]);

  const markCopied = async (key: string, value: string) => {
    const ok = await copyTextSafe(value);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    }
  };

  const footerAttribution = (
    <p data-lodynest-attribution="true" {...stylex.props(styles.footerAttribution)}>
      {t(
        'settings.serverManagement.footerAttribution',
        'Built-in server & multi-device sync · Developed by LodyNest'
      )}
    </p>
  );

  // Regular web browser fallback: native boxed server facts + bootstrap link.
  if (!desktopBridge) {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return (
      <div className={settingContainerClass}>
        <CompactSection title={t('settings.about.cloudServer', 'Server')} boxed>
          <CompactRow
            leading={
              <span {...stylex.props(styles.glyph, styles.glyphActive)} aria-hidden="true">
                <Globe {...stylex.props(styles.icon)} />
              </span>
            }
            label={t('settings.about.currentOrigin', 'Endpoint')}
            helper={<span {...stylex.props(styles.monoTruncate)}>{origin}</span>}
          >
            {origin ? (
              <Button
                size="small"
                variant="secondary"
                onClick={() => void markCopied('web-origin', origin)}
              >
                {copiedKey === 'web-origin' ? (
                  <Check {...stylex.props(styles.icon, styles.iconSuccess)} />
                ) : (
                  <Copy {...stylex.props(styles.icon)} />
                )}
                {copiedKey === 'web-origin'
                  ? t('settings.host.copied', 'Copied')
                  : t('settings.host.copyInvite', 'Copy')}
              </Button>
            ) : null}
          </CompactRow>
          <CompactLinkRow
            label={t('settings.about.trustAndCli', 'Certificate & CLI setup')}
            detail="/bootstrap"
            onClick={() => {
              if (typeof window !== 'undefined') window.open('/bootstrap', '_blank', 'noopener');
            }}
          />
        </CompactSection>
        {footerAttribution}
      </div>
    );
  }

  const handleStartHost = async () => {
    if (!desktopBridge.startHost) return;
    setHostBusy(true);
    setHostError(null);
    try {
      const parsedPort = Number(hostPortInput.trim());
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        throw new Error(
          t('settings.host.invalidPort', 'Port must be an integer between 1 and 65535.')
        );
      }
      const snap = await desktopBridge.startHost({
        port: parsedPort,
        name: hostNameInput.trim() || undefined,
        publicHost: hostPublicInput.trim() || undefined,
        withLocalAgent: hostWithAgent,
      });
      setHostState(snap);
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleStopHost = async () => {
    if (!desktopBridge.stopHost) return;
    setHostBusy(true);
    setHostError(null);
    try {
      const snap = await desktopBridge.stopHost();
      setHostState(snap);
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleConnectSelfToHost = async () => {
    if (!desktopBridge.connectSelfToHost) return;
    setHostBusy(true);
    setHostError(null);
    try {
      await desktopBridge.connectSelfToHost();
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
      setHostBusy(false);
    }
  };

  const handleCreateInvite = async () => {
    if (!desktopBridge.createHostInvite) return;
    setHostBusy(true);
    setHostError(null);
    try {
      await desktopBridge.createHostInvite({ maxUses: 5, ttlHours: 24 });
      if (desktopBridge.getHostState) {
        setHostState(await desktopBridge.getHostState());
      }
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleRefreshNetwork = async () => {
    if (!desktopBridge.refreshHostNetwork) return;
    setHostBusy(true);
    setHostError(null);
    try {
      const snap = await desktopBridge.refreshHostNetwork();
      setHostState(snap);
    } catch (err) {
      setHostError(err instanceof Error ? err.message : String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleConnect = async () => {
    if (!uri.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const profile = await desktopBridge.connectBootstrap({
        uri: uri.trim(),
        name: label.trim() || undefined,
      });
      await desktopBridge.switchMode({ mode: 'cloud', profileId: profile.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const handleSwitchMode = async (
    target: { mode: 'local' } | { mode: 'cloud'; profileId: string }
  ) => {
    setBusy(true);
    setError(null);
    try {
      await desktopBridge.switchMode(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const handleRemove = async (profileId: string) => {
    setBusy(true);
    setError(null);
    try {
      await desktopBridge.removeProfile(profileId);
      const next = await desktopBridge.getState();
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const isLocal = !state || state.mode === 'local';
  const isConnectedToSelf = state?.mode === 'cloud' && state.activeProfileId === 'this-device';
  const hostRunning = hostState?.status === 'running';
  const hostStopping = hostState?.status === 'stopping';
  const hostStarting = hostState?.status === 'starting';
  const hostTransitioning = hostStarting || hostStopping;
  const remoteEndpoints = (hostState?.endpoints ?? []).filter((ep) => ep.kind !== 'local');
  const visibleEndpoints =
    remoteEndpoints.length > 0 ? remoteEndpoints : (hostState?.endpoints ?? []);
  const activeInvites = (hostState?.invites ?? []).filter((inv) => inv.used < inv.maxUses);
  const downloadPercent = hostState?.downloadProgress?.percent ?? null;

  const hostStatusLabel = hostRunning
    ? `${t('settings.host.statusRunning', 'Running')} :${hostState.port}`
    : hostStopping
      ? t('settings.host.statusStopping', 'Stopping…')
      : hostStarting
        ? downloadPercent != null
          ? `${t('settings.host.statusStarting', 'Starting…')} ${downloadPercent}%`
          : t('settings.host.statusStarting', 'Starting…')
        : t('settings.host.statusStopped', 'Stopped');

  const agentSummary = !hostState?.agent.enabled
    ? t('settings.host.agentDisabled', 'Agent off')
    : hostState.agent.state === 'running'
      ? t('settings.host.agentRunning', {
          machine: hostState.agent.machineName,
          defaultValue: `Agent online · ${hostState.agent.machineName}`,
        })
      : hostState.agent.state === 'bootstrapping'
        ? t('settings.host.agentBootstrapping', 'Agent connecting…')
        : t('settings.host.agentUnavailable', 'Agent unavailable');

  const advancedSummary = [
    t('settings.host.portSummary', {
      port: hostPortInput.trim() || '8443',
      defaultValue: `Port ${hostPortInput.trim() || '8443'}`,
    }),
    hostNameInput.trim() || null,
    hostPublicInput.trim() || null,
  ]
    .filter(Boolean)
    .join(' · ');

  const hostStatusError = hostError || hostState?.error || null;

  return (
    <div className={settingContainerClass}>
      {/* 1. This Device Server (native flat section matching General / CliDaemonSetting) */}
      {desktopBridge.getHostState ? (
        <>
          <CompactSection title={t('settings.host.sectionTitle', 'This Device Server')}>
            <CompactRow
              label={t('settings.host.toggleLabel', 'Built-in server')}
              info={t('settings.host.lifecycleShort', 'Stops when app quits')}
              helper={
                hostStatusError ? (
                  <span {...stylex.props(styles.errorText)}>{hostStatusError}</span>
                ) : hostTransitioning ? (
                  <div {...stylex.props(styles.progressWrap)}>
                    <span>{hostState?.statusMessage || hostStatusLabel}</span>
                    {hostStarting && downloadPercent != null ? (
                      <div
                        {...stylex.props(styles.progressTrack)}
                        role="progressbar"
                        aria-valuenow={downloadPercent}
                      >
                        <div
                          {...stylex.props(styles.progressFill)}
                          style={{ width: `${Math.max(4, Math.min(100, downloadPercent))}%` }}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : undefined
              }
              helperBlock={hostTransitioning}
              alignTop={Boolean(hostStatusError || hostTransitioning)}
            >
              <span {...stylex.props(styles.status)}>
                <span
                  {...stylex.props(
                    styles.dot,
                    hostRunning
                      ? styles.dotSuccess
                      : hostTransitioning
                        ? styles.dotWarning
                        : styles.dotIdle
                  )}
                />
                {hostStatusLabel}
              </span>
              {hostRunning ? (
                <>
                  {isConnectedToSelf ? (
                    <span {...stylex.props(styles.status, styles.statusSuccessText)}>
                      <Check {...stylex.props(styles.icon)} aria-hidden="true" />
                      {t('settings.host.connectedSelfBadge', 'Connected')}
                    </span>
                  ) : (
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={hostBusy}
                      onClick={() => void handleConnectSelfToHost()}
                    >
                      {t('settings.host.connectSelfButton', 'Connect')}
                    </Button>
                  )}
                  <Button
                    size="small"
                    variant="secondary"
                    tone="destructive"
                    disabled={hostBusy}
                    onClick={() => void handleStopHost()}
                  >
                    <Square {...stylex.props(styles.icon)} />
                    {t('settings.host.stopButton', 'Stop')}
                  </Button>
                </>
              ) : (
                <Button
                  size="small"
                  variant="primary"
                  disabled={hostBusy || hostTransitioning}
                  onClick={() => void handleStartHost()}
                >
                  {hostTransitioning ? (
                    <Spinner size="small" />
                  ) : (
                    <Play {...stylex.props(styles.icon)} />
                  )}
                  {hostStopping
                    ? t('settings.host.statusStopping', 'Stopping…')
                    : hostStarting
                      ? t('settings.host.statusStarting', 'Starting…')
                      : t('settings.host.startButton', 'Start')}
                </Button>
              )}
            </CompactRow>

            {!hostRunning ? (
              <CompactRow
                label={t('settings.host.withAgentLabel', 'Also run as Agent Host')}
                info={t(
                  'settings.host.withAgentHelper',
                  'Allow remote devices to run agents on this machine.'
                )}
              >
                <Switch
                  checked={hostWithAgent}
                  disabled={hostBusy || hostTransitioning}
                  onCheckedChange={setHostWithAgent}
                />
              </CompactRow>
            ) : (
              <CompactRow
                label={t('settings.host.agentStatusLabel', 'Agent')}
                helper={
                  hostState.agent.lastError ? (
                    <span {...stylex.props(styles.errorText)}>{hostState.agent.lastError}</span>
                  ) : undefined
                }
              >
                <span {...stylex.props(styles.status)}>
                  <span
                    {...stylex.props(
                      styles.dot,
                      hostState.agent.state === 'running'
                        ? styles.dotSuccess
                        : hostState.agent.state === 'bootstrapping'
                          ? styles.dotWarning
                          : styles.dotIdle
                    )}
                  />
                  {agentSummary}
                </span>
              </CompactRow>
            )}
          </CompactSection>

          {/* Stopped: native inline disclosure (matches GeneralSettings -> Advanced) */}
          {!hostRunning ? (
            <>
              <button
                type="button"
                data-lodynest-host-advanced-toggle="true"
                aria-expanded={hostAdvancedOpen}
                onClick={() => setHostAdvancedOpen((open) => !open)}
                {...stylex.props(styles.disclosureToggle)}
              >
                <ChevronRight
                  aria-hidden="true"
                  {...stylex.props(
                    styles.disclosureChevron,
                    hostAdvancedOpen && styles.disclosureChevronOpen
                  )}
                />
                <span>{t('settings.host.advancedToggle', 'Advanced')}</span>
                <span {...stylex.props(styles.disclosureMeta)}>· {advancedSummary}</span>
              </button>

              {hostAdvancedOpen ? (
                <CompactSection boxed>
                  <CompactRow label={t('settings.host.portLabel', 'Port')}>
                    <div {...stylex.props(styles.fieldInput)}>
                      <Input
                        value={hostPortInput}
                        disabled={hostBusy || hostTransitioning}
                        onChange={(e) => setHostPortInput(e.target.value)}
                        placeholder="8443"
                        controlHeight="calc(var(--spacing) * 8)"
                      />
                    </div>
                  </CompactRow>
                  <CompactRow label={t('settings.host.nameLabel', 'Name')}>
                    <div {...stylex.props(styles.fieldInput)}>
                      <Input
                        value={hostNameInput}
                        disabled={hostBusy || hostTransitioning}
                        onChange={(e) => setHostNameInput(e.target.value)}
                        placeholder={hostState?.serverName || 'My LodyNest'}
                        controlHeight="calc(var(--spacing) * 8)"
                      />
                    </div>
                  </CompactRow>
                  <CompactRow label={t('settings.host.publicHostLabel', 'Public host (optional)')}>
                    <div {...stylex.props(styles.fieldInput)}>
                      <Input
                        value={hostPublicInput}
                        disabled={hostBusy || hostTransitioning}
                        onChange={(e) => setHostPublicInput(e.target.value)}
                        placeholder={t(
                          'settings.host.publicHostPlaceholder',
                          'Auto-detect LAN & Tailscale'
                        )}
                        controlHeight="calc(var(--spacing) * 8)"
                      />
                    </div>
                  </CompactRow>
                  <div {...stylex.props(styles.cliNoteRow)}>
                    <Terminal {...stylex.props(styles.icon)} aria-hidden="true" />
                    <span>{t('settings.host.cliHint', 'Terminal equivalent: lodynest host')}</span>
                  </div>
                </CompactSection>
              ) : null}
            </>
          ) : (
            /* Running: native boxed Endpoints card + inline Credentials disclosure */
            <>
              <CompactSection
                title={t('settings.host.endpointsLabel', 'Endpoints')}
                boxed
                actions={
                  <Button
                    disabled={hostBusy}
                    title={t('settings.host.refreshNetwork', 'Refresh')}
                    aria-label={t('settings.host.refreshNetwork', 'Refresh')}
                    onClick={() => void handleRefreshNetwork()}
                  >
                    <RefreshCw {...stylex.props(styles.icon)} />
                  </Button>
                }
              >
                {visibleEndpoints.map((ep) => (
                  <div key={ep.origin} {...stylex.props(styles.endpointRow)}>
                    <div {...stylex.props(styles.endpointLeft)}>
                      <span {...stylex.props(styles.kindTag)}>
                        {getEndpointKindLabel(ep.kind, t)}
                      </span>
                      <span {...stylex.props(styles.endpointOrigin)} title={ep.origin}>
                        {ep.origin}
                      </span>
                    </div>
                    <div {...stylex.props(styles.rowActions)}>
                      {ep.bootstrapUri ? (
                        <Button
                          size="small"
                          variant="secondary"
                          onClick={() => void markCopied(`uri:${ep.origin}`, ep.bootstrapUri!)}
                        >
                          {copiedKey === `uri:${ep.origin}` ? (
                            <Check {...stylex.props(styles.icon, styles.iconSuccess)} />
                          ) : (
                            <Copy {...stylex.props(styles.icon)} />
                          )}
                          {copiedKey === `uri:${ep.origin}`
                            ? t('settings.host.copied', 'Copied')
                            : t('settings.host.copyUri', 'Copy URI')}
                        </Button>
                      ) : null}
                      <Button
                        size="small"
                        variant="ghost"
                        icon
                        title={t('settings.host.openBootstrap', 'Open bootstrap guide (/bootstrap)')}
                        aria-label={t(
                          'settings.host.openBootstrap',
                          'Open bootstrap guide (/bootstrap)'
                        )}
                        onClick={() => {
                          if (typeof window !== 'undefined') {
                            window.open(`${ep.origin}/bootstrap`, '_blank', 'noopener');
                          }
                        }}
                      >
                        <ExternalLink {...stylex.props(styles.icon)} />
                      </Button>
                    </div>
                  </div>
                ))}
              </CompactSection>

              <button
                type="button"
                data-lodynest-host-credentials-toggle="true"
                aria-expanded={hostCredentialsOpen}
                onClick={() => setHostCredentialsOpen((open) => !open)}
                {...stylex.props(styles.disclosureToggle)}
              >
                <ChevronRight
                  aria-hidden="true"
                  {...stylex.props(
                    styles.disclosureChevron,
                    hostCredentialsOpen && styles.disclosureChevronOpen
                  )}
                />
                <span>{t('settings.host.credentialsToggle', 'Account, Invites & CA')}</span>
                <span {...stylex.props(styles.disclosureMeta)}>
                  ·{' '}
                  {activeInvites.length > 0
                    ? t('settings.host.credentialsSummary', {
                        count: activeInvites.length,
                        defaultValue: `${activeInvites.length} active invites`,
                      })
                    : t('settings.host.noInvites', 'No active invites')}
                </span>
              </button>

              {hostCredentialsOpen ? (
                <CompactSection boxed>
                  {hostState.adminEmail ? (
                    <CompactRow
                      label={t('settings.host.adminLabel', 'Admin')}
                      helper={
                        <span {...stylex.props(styles.mono)}>
                          {hostState.adminEmail}
                          {hostState.initialAdminPassword
                            ? ` · ${revealAdminPw ? hostState.initialAdminPassword : '••••••••'}`
                            : ''}
                        </span>
                      }
                    >
                      {hostState.initialAdminPassword ? (
                        <>
                          <Button
                            size="small"
                            variant="ghost"
                            icon
                            title={
                              revealAdminPw
                                ? t('settings.host.hidePassword', 'Hide password')
                                : t('settings.host.revealPassword', 'Show password')
                            }
                            aria-label={
                              revealAdminPw
                                ? t('settings.host.hidePassword', 'Hide password')
                                : t('settings.host.revealPassword', 'Show password')
                            }
                            onClick={() => setRevealAdminPw((prev) => !prev)}
                          >
                            {revealAdminPw ? (
                              <EyeOff {...stylex.props(styles.icon)} />
                            ) : (
                              <Eye {...stylex.props(styles.icon)} />
                            )}
                          </Button>
                          <Button
                            size="small"
                            variant="ghost"
                            icon
                            title={t('settings.host.copyPassword', 'Copy password')}
                            aria-label={t('settings.host.copyPassword', 'Copy password')}
                            onClick={() =>
                              void markCopied('admin-pw', hostState.initialAdminPassword!)
                            }
                          >
                            {copiedKey === 'admin-pw' ? (
                              <Check {...stylex.props(styles.icon, styles.iconSuccess)} />
                            ) : (
                              <Copy {...stylex.props(styles.icon)} />
                            )}
                          </Button>
                        </>
                      ) : null}
                    </CompactRow>
                  ) : null}

                  <CompactRow
                    label={t('settings.host.invitesLabel', 'Invites')}
                    helper={
                      activeInvites.length > 0 ? (
                        <div {...stylex.props(styles.inviteList)}>
                          {activeInvites.slice(-3).map((inv) => (
                            <span key={inv.code} {...stylex.props(styles.inviteChip)}>
                              <span>{inv.code}</span>
                              <span {...stylex.props(styles.inviteUsage)}>
                                {inv.used}/{inv.maxUses}
                              </span>
                              <Button
                                size="mini"
                                variant="ghost"
                                icon
                                title={t('settings.host.copyInvite', 'Copy')}
                                aria-label={t('settings.host.copyInvite', 'Copy')}
                                onClick={() => void markCopied(`inv:${inv.code}`, inv.code)}
                              >
                                {copiedKey === `inv:${inv.code}` ? (
                                  <Check {...stylex.props(styles.icon, styles.iconSuccess)} />
                                ) : (
                                  <Copy {...stylex.props(styles.icon)} />
                                )}
                              </Button>
                            </span>
                          ))}
                        </div>
                      ) : (
                        t('settings.host.noInvites', 'No active invites')
                      )
                    }
                    helperBlock={activeInvites.length > 0}
                    alignTop={activeInvites.length > 0}
                  >
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={hostBusy}
                      onClick={() => void handleCreateInvite()}
                    >
                      <Plus {...stylex.props(styles.icon)} />
                      {t('settings.host.createInvite', 'New')}
                    </Button>
                  </CompactRow>

                  {hostState.caFingerprintHuman ? (
                    <CompactRow
                      label={t('settings.host.fingerprintLabel', 'Root CA')}
                      helper={
                        <span
                          {...stylex.props(styles.monoTruncate)}
                          title={hostState.caFingerprintHuman}
                        >
                          {hostState.caFingerprintHuman}
                        </span>
                      }
                    >
                      <Button
                        size="small"
                        variant="ghost"
                        icon
                        title={t('settings.host.copyInvite', 'Copy')}
                        aria-label={t('settings.host.copyInvite', 'Copy')}
                        onClick={() => void markCopied('ca-fp', hostState.caFingerprintHuman!)}
                      >
                        {copiedKey === 'ca-fp' ? (
                          <Check {...stylex.props(styles.icon, styles.iconSuccess)} />
                        ) : (
                          <Copy {...stylex.props(styles.icon)} />
                        )}
                      </Button>
                    </CompactRow>
                  ) : null}
                </CompactSection>
              ) : null}
            </>
          )}
        </>
      ) : null}

      {/* 2. Connections (native boxed records card matching Lody catalogs) */}
      <CompactSection
        title={t('settings.serverManagement.connectionsTitle', 'Connections')}
        boxed
      >
        <CompactRow
          leading={
            <span
              {...stylex.props(styles.glyph, isLocal && styles.glyphActive)}
              aria-hidden="true"
            >
              <Laptop {...stylex.props(styles.icon)} />
            </span>
          }
          label={t('login.localModeShort', 'Local mode')}
          helper={t('settings.serverManagement.localModeShortDesc', 'Offline on this device')}
        >
          {isLocal ? (
            <span {...stylex.props(styles.status, styles.statusSuccessText)}>
              <span {...stylex.props(styles.dot, styles.dotSuccess)} />
              {t('common.active', 'Active')}
            </span>
          ) : (
            <Button
              size="small"
              variant="secondary"
              disabled={busy}
              onClick={() => void handleSwitchMode({ mode: 'local' })}
            >
              {t('common.switch', 'Switch')}
            </Button>
          )}
        </CompactRow>

        {(state?.profiles ?? []).map((profile) => {
          const active = state?.mode === 'cloud' && state.activeProfileId === profile.id;
          const isSelfHost = profile.id === 'this-device';
          return (
            <CompactRow
              key={profile.id}
              leading={
                <span
                  {...stylex.props(styles.glyph, active && styles.glyphActive)}
                  aria-hidden="true"
                >
                  {isSelfHost ? (
                    <Server {...stylex.props(styles.icon)} />
                  ) : (
                    <Globe {...stylex.props(styles.icon)} />
                  )}
                </span>
              }
              label={profile.name}
              helper={
                <span
                  {...stylex.props(styles.helperInline)}
                  title={`${profile.publicOrigin} · CA ${profile.caFingerprintHuman}`}
                >
                  {isSelfHost ? (
                    <span {...stylex.props(styles.kindTag)}>
                      {t('settings.serverManagement.thisDeviceTag', 'This device')}
                    </span>
                  ) : null}
                  <span {...stylex.props(styles.monoTruncate)}>{profile.publicOrigin}</span>
                </span>
              }
              helperBlock
            >
              {active ? (
                <span {...stylex.props(styles.status, styles.statusSuccessText)}>
                  <span {...stylex.props(styles.dot, styles.dotSuccess)} />
                  {t('common.active', 'Active')}
                </span>
              ) : (
                <>
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      void handleSwitchMode({ mode: 'cloud', profileId: profile.id })
                    }
                  >
                    {t('common.switch', 'Switch')}
                  </Button>
                  <Button
                    size="small"
                    variant="ghost"
                    icon
                    tone="destructive"
                    disabled={busy}
                    title={t('common.remove', 'Remove')}
                    aria-label={t('common.remove', 'Remove')}
                    onClick={() => void handleRemove(profile.id)}
                  >
                    <Trash2 {...stylex.props(styles.icon)} />
                  </Button>
                </>
              )}
            </CompactRow>
          );
        })}

        {showAddForm ? (
          <div {...stylex.props(styles.addForm)}>
            <div {...stylex.props(styles.addFormRow)}>
              <Input
                value={uri}
                disabled={busy}
                onChange={(e) => setUri(e.target.value)}
                placeholder="lodynest://v1?url=…&ca=…"
                controlHeight="calc(var(--spacing) * 8)"
              />
              <Button
                size="small"
                variant="primary"
                disabled={busy || !uri.trim()}
                onClick={() => void handleConnect()}
              >
                {busy ? <Spinner size="small" /> : null}
                {busy ? t('common.connecting', 'Connecting…') : t('common.connect', 'Connect')}
              </Button>
            </div>
            <div {...stylex.props(styles.addFormRow)}>
              <Input
                value={label}
                disabled={busy}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t('settings.about.serverLabelOptional', 'Label (optional)')}
                controlHeight="calc(var(--spacing) * 8)"
              />
              <Button
                size="small"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setShowAddForm(false);
                  setError(null);
                }}
              >
                {t('common.cancel', 'Cancel')}
              </Button>
            </div>
            {error ? (
              <p role="alert" {...stylex.props(styles.errorText)}>
                {error}
              </p>
            ) : null}
          </div>
        ) : (
          <CompactLinkRow
            label={t('settings.serverManagement.addServer', 'Connect another server')}
            to="open"
            onClick={() => setShowAddForm(true)}
          />
        )}
      </CompactSection>

      {error && !showAddForm ? (
        <p role="alert" {...stylex.props(styles.errorText)}>
          {error}
        </p>
      ) : null}

      {/* 3. Subtle Attribution Footer */}
      {footerAttribution}
    </div>
  );
}

/**
 * Standalone Desktop Settings -> Server Management page component.
 */
export function LodyNestServerSettingsComponent() {
  ensureLodyNestI18nOverlay();
  const { t } = useTranslation();
  return (
    <div data-lodynest-server-settings="true">
      <SettingsPageLead>
        {t(
          'settings.serverManagement.shortLead',
          'Host a server on this device, or switch between local and remote connections.'
        )}
      </SettingsPageLead>
      <LodyNestServerSettingsBody />
    </div>
  );
}
