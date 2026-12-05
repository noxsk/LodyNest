import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetAtom } from 'jotai';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Server,
  Terminal,
} from 'lucide-react';
import { getServerNow } from '@lody/shared';
import { Button } from '@lody/ui/button';
import { Spinner } from '@lody/ui/spinner';
import { Tooltip } from '@lody/ui/tooltip';
import { colors } from '@lody/ui/tokens/colors.stylex';
import { space, text as uiText } from '@lody/ui/tokens/scales.stylex';
import { Dialog } from '@/ui/dialog';
import { toast } from '@/lib/toast';
import { writeTextToClipboard } from '@/lib/clipboard';
import { isLocalAppPlatform } from '@/lib/app-platform';
import { settingsActiveTabAtom, settingsDialogOpenAtom } from '@/atoms';
import type { SettingsTabId } from '@/components/settings/settings-tabs';
import type {
  MachinePairingCloudProvisionConfig,
  MachinePairingDialogProps,
} from '@lody-upstream/components/chat/machine-pairing-dialog';
import { getDesktopBridge, type DesktopConnectionState } from './desktop-bridge';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';
import {
  LODYNEST_SERVER_QUICKSTART_COMMAND,
  shouldShowLodyNestLocalInterconnectGuide,
} from './selfhost-daemon-installation';
import {
  LODYNEST_MIGRATION_TAB_ID,
  LODYNEST_SERVER_TAB_ID,
} from './selfhost-settings-tabs-policy';

ensureLodyNestI18nOverlay();

export type { MachinePairingCloudProvisionConfig, MachinePairingDialogProps };

const MONO = 'var(--font-mono, ui-monospace, monospace)';

const styles = stylex.create({
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[3],
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[2.5],
    padding: space[4],
    borderRadius: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.selectedFill,
    backgroundColor: 'transparent',
  },
  cardRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: space[3],
  },
  iconBox: {
    display: 'flex',
    width: '36px',
    height: '36px',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: '8px',
    backgroundColor: colors.hoverFill,
    color: colors.label,
  },
  cardText: {
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',
    minWidth: 0,
    flexGrow: 1,
  },
  cardTitle: {
    margin: 0,
    fontSize: uiText.bodySize,
    fontWeight: 500,
    color: colors.label,
  },
  cardDesc: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
  },
  commandBox: {
    position: 'relative',
    padding: space[3],
    paddingRight: '44px',
    borderRadius: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.selectedFill,
    backgroundColor: colors.hoverFill,
  },
  commandText: {
    display: 'block',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    fontFamily: MONO,
    fontSize: uiText.footnoteSize,
    lineHeight: '1.5',
    color: colors.label,
  },
  copyBtn: {
    position: 'absolute',
    top: space[1.5],
    right: space[1.5],
  },
  savedProfileRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
    paddingInline: space[3],
    paddingBlock: space[2],
    borderRadius: '8px',
    backgroundColor: colors.hoverFill,
  },
  savedProfileMeta: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
  },
  savedProfileName: {
    fontSize: uiText.footnoteSize,
    fontWeight: 500,
    color: colors.label,
  },
  monoSmall: {
    fontFamily: MONO,
    fontSize: uiText.footnoteSize,
    color: colors.secondaryLabel,
    overflowWrap: 'anywhere',
  },
  actionsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space[2],
  },
  footerRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
    width: '100%',
  },
  attribution: {
    fontSize: uiText.footnoteSize,
    color: colors.tertiaryLabel,
  },
  centered: {
    display: 'flex',
    minHeight: '160px',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[3],
    textAlign: 'center',
  },
  errorText: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    color: colors.destructive,
  },
  mutedText: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    color: colors.secondaryLabel,
  },
  expiryRow: {
    display: 'flex',
    alignItems: 'center',
    gap: space[1.5],
    margin: 0,
    fontSize: uiText.footnoteSize,
    color: colors.secondaryLabel,
  },
  connectedTitle: {
    display: 'flex',
    alignItems: 'center',
    gap: space[2],
  },
  icon16: { width: '16px', height: '16px', flexShrink: 0 },
  icon14: { width: '14px', height: '14px', flexShrink: 0 },
  icon20: { width: '20px', height: '20px', flexShrink: 0 },
  iconSuccess: { color: colors.success },
});

function formatRemainingTime(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/**
 * Local Mode interconnection guide: replaces the dead-end "Could not create a
 * connection request" error with clear, actionable guidance to connect or deploy
 * a self-hosted LodyNest hub for multi-device collaboration.
 */
function LocalInterconnectGuideDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  ensureLodyNestI18nOverlay();
  const { t } = useTranslation();
  const desktopBridge = getDesktopBridge();
  const setSettingsOpen = useSetAtom(settingsDialogOpenAtom);
  const setSettingsActiveTab = useSetAtom(settingsActiveTabAtom);
  const [connState, setConnState] = useState<DesktopConnectionState | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !desktopBridge) return;
    let cancelled = false;
    void desktopBridge
      .getState()
      .then((next) => {
        if (!cancelled) setConnState(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [desktopBridge, open]);

  const openLodyNestSettingsTab = (tabId: string) => {
    onOpenChange(false);
    setSettingsActiveTab(tabId as SettingsTabId);
    setSettingsOpen(true);
  };

  const handleCopyInitCommand = async () => {
    try {
      await writeTextToClipboard(LODYNEST_SERVER_QUICKSTART_COMMAND);
      toast.success(t('pairing.copied', 'Copied to clipboard'));
    } catch {
      toast.error(t('common.copyFailed', 'Failed to copy'));
    }
  };

  const handleSwitchProfile = async (profileId: string) => {
    if (!desktopBridge) return;
    setSwitchingId(profileId);
    try {
      await desktopBridge.switchMode({ mode: 'cloud', profileId });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setSwitchingId(null);
    }
  };

  const savedProfiles = connState?.profiles ?? [];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content width="38rem">
        <div data-lodynest-interconnect-guide="true" {...stylex.props(styles.stack)}>
          <Dialog.Header>
            <Dialog.Title>
              {t('pairing.local.title', 'Connect devices with LodyNest')}
            </Dialog.Title>
            <Dialog.Description>
              {t(
                'pairing.local.description',
                'You are currently in Local Mode (no server), which runs only on this machine. Connect to a self-hosted LodyNest server to collaborate seamlessly across multiple computers, servers, and mobile devices.'
              )}
            </Dialog.Description>
          </Dialog.Header>

          {savedProfiles.length > 0 ? (
            <div {...stylex.props(styles.card)}>
              <div {...stylex.props(styles.cardRow)}>
                <div {...stylex.props(styles.iconBox)}>
                  <Server {...stylex.props(styles.icon16)} aria-hidden="true" />
                </div>
                <div {...stylex.props(styles.cardText)}>
                  <p {...stylex.props(styles.cardTitle)}>
                    {t('pairing.local.savedServersTitle', 'Switch to a saved LodyNest server')}
                  </p>
                  <p {...stylex.props(styles.cardDesc)}>
                    {t(
                      'pairing.local.savedServersDesc',
                      'You already have a configured LodyNest hub. Switch to it now to pair and manage multiple devices.'
                    )}
                  </p>
                </div>
              </div>
              {savedProfiles.map((profile) => (
                <div key={profile.id} {...stylex.props(styles.savedProfileRow)}>
                  <div {...stylex.props(styles.savedProfileMeta)}>
                    <span {...stylex.props(styles.savedProfileName)}>{profile.name}</span>
                    <span {...stylex.props(styles.monoSmall)}>{profile.publicOrigin}</span>
                  </div>
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={switchingId !== null}
                    onClick={() => void handleSwitchProfile(profile.id)}
                  >
                    {switchingId === profile.id ? <Spinner size="small" /> : null}
                    {t('pairing.local.switchNow', 'Switch & connect')}
                  </Button>
                </div>
              ))}
            </div>
          ) : null}

          <div {...stylex.props(styles.card)}>
            <div {...stylex.props(styles.cardRow)}>
              <div {...stylex.props(styles.iconBox)}>
                <Server {...stylex.props(styles.icon16)} aria-hidden="true" />
              </div>
              <div {...stylex.props(styles.cardText)}>
                <p {...stylex.props(styles.cardTitle)}>
                  {t('pairing.local.connectCardTitle', 'Have a LodyNest server?')}
                </p>
                <p {...stylex.props(styles.cardDesc)}>
                  {t(
                    'pairing.local.connectCardDesc',
                    'Paste your server bootstrap URI (lodynest://v1?…) in Server Management to enable end-to-end encrypted multi-device sync. Local chats and settings can also be merged anytime via Data Migration.'
                  )}
                </p>
              </div>
            </div>
            <div {...stylex.props(styles.actionsRow)}>
              <Button
                size="small"
                variant="secondary"
                data-interconnect-open-server-btn="true"
                onClick={() => openLodyNestSettingsTab(LODYNEST_SERVER_TAB_ID)}
              >
                {t('pairing.local.openServerSettings', 'Open Server Management')}
                <ArrowRight {...stylex.props(styles.icon14)} aria-hidden="true" />
              </Button>
              <Button
                size="small"
                variant="ghost"
                data-interconnect-open-migration-btn="true"
                onClick={() => openLodyNestSettingsTab(LODYNEST_MIGRATION_TAB_ID)}
              >
                {t('pairing.local.openDataMigration', 'Data Migration')}
              </Button>
            </div>
          </div>

          <div {...stylex.props(styles.card)}>
            <div {...stylex.props(styles.cardRow)}>
              <div {...stylex.props(styles.iconBox)}>
                <Terminal {...stylex.props(styles.icon16)} aria-hidden="true" />
              </div>
              <div {...stylex.props(styles.cardText)}>
                <p {...stylex.props(styles.cardTitle)}>
                  {t('pairing.local.selfHostTitle', 'Deploy your own LodyNest hub')}
                </p>
                <p {...stylex.props(styles.cardDesc)}>
                  {t(
                    'pairing.local.selfHostDesc',
                    'Run these commands on any VPS, homelab, or Tailscale host to start your private LodyNest interconnection service:'
                  )}
                </p>
              </div>
            </div>
            <div {...stylex.props(styles.commandBox)}>
              <code {...stylex.props(styles.commandText)}>
                {LODYNEST_SERVER_QUICKSTART_COMMAND}
              </code>
              <Tooltip.Root>
                <Tooltip.Trigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="mini"
                      icon
                      xstyle={styles.copyBtn}
                      onClick={() => void handleCopyInitCommand()}
                      aria-label={t('machinePairing.copyCommand', 'Copy command')}
                    >
                      <Copy {...stylex.props(styles.icon14)} aria-hidden="true" />
                    </Button>
                  }
                />
                <Tooltip.Content>
                  {t('machinePairing.copyCommand', 'Copy command')}
                </Tooltip.Content>
              </Tooltip.Root>
            </div>
            <p {...stylex.props(styles.cardDesc)}>
              {t(
                'pairing.local.selfHostFootnote',
                'After startup, copy the printed lodynest://v1?… bootstrap URI into Settings → Server Management. Other devices can join via `lodynest cloud connect <uri>`.'
              )}
            </p>
          </div>

          <Dialog.Footer>
            <div {...stylex.props(styles.footerRow)}>
              <span data-lodynest-attribution="true" {...stylex.props(styles.attribution)}>
                {t('pairing.local.attribution', 'Multi-device interconnection powered by LodyNest')}
              </span>
              <div {...stylex.props(styles.actionsRow)}>
                <Button variant="ghost" onClick={() => onOpenChange(false)}>
                  {t('common.close', 'Close')}
                </Button>
                <Button
                  data-interconnect-primary-btn="true"
                  onClick={() => openLodyNestSettingsTab(LODYNEST_SERVER_TAB_ID)}
                >
                  {t('pairing.local.openServerSettings', 'Open Server Management')}
                </Button>
              </div>
            </div>
          </Dialog.Footer>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/**
 * Unified LodyNest MachinePairingDialog:
 * - In Local Mode: guides users cleanly to LodyNest's self-hosted interconnection service
 *   instead of failing with "Could not create a connection request".
 * - In Cloud Mode: preserves the full live pairing state machine while directing users
 *   to their own self-hosted `/bootstrap` page and `lodynest cloud pair` command.
 */
export function MachinePairingDialog(props: MachinePairingDialogProps) {
  ensureLodyNestI18nOverlay();
  const { t } = useTranslation();
  const isLocal = shouldShowLodyNestLocalInterconnectGuide({
    isLocalPlatform: isLocalAppPlatform(),
    createError: props.createError,
  });

  const [commandPlatform, setCommandPlatform] = useState<'unix' | 'windows'>('unix');
  const [cancelling, setCancelling] = useState(false);
  const [nowMs, setNowMs] = useState(() => getServerNow());

  useEffect(() => {
    if (!props.open || props.status !== 'pending' || !props.expiresAt) return undefined;
    setNowMs(getServerNow());
    const timer = setInterval(() => setNowMs(getServerNow()), 1000);
    return () => clearInterval(timer);
  }, [props.expiresAt, props.open, props.status]);

  if (isLocal) {
    return (
      <LocalInterconnectGuideDialog open={props.open} onOpenChange={props.onOpenChange} />
    );
  }

  const connected = props.status === 'registered';
  const activeCommand =
    commandPlatform === 'windows' && props.windowsCommand ? props.windowsCommand : props.command;
  const remainingMs = props.expiresAt ? Math.max(0, props.expiresAt - nowMs) : null;
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const copyCommand = async () => {
    if (!activeCommand) return;
    try {
      await writeTextToClipboard(activeCommand);
      toast.success(t('pairing.copied', 'Copied to clipboard'));
    } catch {
      toast.error(t('common.copyFailed', 'Failed to copy'));
    }
  };

  const handleCancel = async () => {
    setCancelling(true);
    try {
      await props.onCancelRequest();
    } finally {
      setCancelling(false);
    }
  };

  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Content width="38rem">
        {connected ? (
          <>
            <Dialog.Header>
              <Dialog.Title xstyle={styles.connectedTitle}>
                <CheckCircle2
                  {...stylex.props(styles.icon20, styles.iconSuccess)}
                  aria-hidden="true"
                />
                {t('machinePairing.connectedTitle', 'Machine connected')}
              </Dialog.Title>
              <Dialog.Description>
                {t(
                  'machinePairing.configureDescription',
                  'Configure the coding agents available on {{machine}}.',
                  { machine: props.machineName ?? props.machineId }
                )}
              </Dialog.Description>
            </Dialog.Header>
            <Dialog.Footer>
              <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
                {t('machinePairing.skipAgentSetup', 'Skip for now')}
              </Button>
              <Button
                onClick={() => {
                  props.onOpenChange(false);
                  props.onConfigureAgents();
                }}
              >
                {t('machinePairing.configureAgents', 'Configure agents')}
              </Button>
            </Dialog.Footer>
          </>
        ) : (
          <div data-lodynest-cloud-pairing="true" {...stylex.props(styles.stack)}>
            <Dialog.Header>
              <Dialog.Title>{t('machinePairing.title', 'Connect a machine')}</Dialog.Title>
              <Dialog.Description>
                {t(
                  'pairing.cloud.description',
                  'Connect another computer or server to your self-hosted LodyNest hub below.'
                )}
              </Dialog.Description>
            </Dialog.Header>

            {props.creating ? (
              <div {...stylex.props(styles.centered)}>
                <Spinner diameter="calc(var(--spacing) * 5)" aria-hidden="true" />
              </div>
            ) : props.createError ? (
              <div {...stylex.props(styles.centered)}>
                <p {...stylex.props(styles.errorText)}>
                  {t('machinePairing.createFailed', 'Could not create a connection request.')}
                </p>
                <Button variant="secondary" onClick={props.onRetry}>
                  {t('common.retry', 'Retry')}
                </Button>
              </div>
            ) : props.status === 'pending' ? (
              <>
                <div {...stylex.props(styles.card)}>
                  <div {...stylex.props(styles.cardRow)}>
                    <div {...stylex.props(styles.iconBox)}>
                      <Server {...stylex.props(styles.icon16)} aria-hidden="true" />
                    </div>
                    <div {...stylex.props(styles.cardText)}>
                      <p {...stylex.props(styles.cardTitle)}>
                        {t(
                          'pairing.cloud.bootstrapTitle',
                          'Step 1 · Trust this LodyNest server (first time on target device)'
                        )}
                      </p>
                      <p {...stylex.props(styles.cardDesc)}>
                        {t(
                          'pairing.cloud.bootstrapDesc',
                          'Open the bootstrap guide to copy your server URI or install the private Root CA on the remote machine:'
                        )}
                      </p>
                      {currentOrigin ? (
                        <span {...stylex.props(styles.monoSmall)}>{currentOrigin}</span>
                      ) : null}
                    </div>
                  </div>
                  <div {...stylex.props(styles.actionsRow)}>
                    <Button
                      size="small"
                      variant="secondary"
                      onClick={() => {
                        if (typeof window !== 'undefined') {
                          window.open('/bootstrap', '_blank', 'noopener');
                        }
                      }}
                    >
                      <ExternalLink {...stylex.props(styles.icon14)} aria-hidden="true" />
                      {t('pairing.cloud.openBootstrap', 'Open Bootstrap & CA Guide')}
                    </Button>
                  </div>
                </div>

                <div {...stylex.props(styles.card)}>
                  <div {...stylex.props(styles.cardRow)}>
                    <div {...stylex.props(styles.iconBox)}>
                      <Terminal {...stylex.props(styles.icon16)} aria-hidden="true" />
                    </div>
                    <div {...stylex.props(styles.cardText)}>
                      <p {...stylex.props(styles.cardTitle)}>
                        {t('pairing.cloud.cliTitle', 'Step 2 · Pair the remote machine')}
                      </p>
                      <p {...stylex.props(styles.cardDesc)}>
                        {t(
                          'pairing.cloud.cliDesc',
                          'Run this command on the target machine after connecting it to this LodyNest hub:'
                        )}
                      </p>
                    </div>
                  </div>

                  {props.windowsCommand ? (
                    <div {...stylex.props(styles.actionsRow)}>
                      <Button
                        type="button"
                        size="small"
                        variant={commandPlatform === 'unix' ? 'secondary' : 'ghost'}
                        onClick={() => setCommandPlatform('unix')}
                      >
                        {t('machinePairing.unixShell', 'macOS / Linux')}
                      </Button>
                      <Button
                        type="button"
                        size="small"
                        variant={commandPlatform === 'windows' ? 'secondary' : 'ghost'}
                        onClick={() => setCommandPlatform('windows')}
                      >
                        {t('machinePairing.windowsShell', 'Windows (PowerShell)')}
                      </Button>
                    </div>
                  ) : null}

                  <div {...stylex.props(styles.commandBox)}>
                    <code {...stylex.props(styles.commandText)}>{activeCommand}</code>
                    <Tooltip.Root>
                      <Tooltip.Trigger
                        render={
                          <Button
                            type="button"
                            variant="ghost"
                            size="mini"
                            icon
                            xstyle={styles.copyBtn}
                            onClick={() => void copyCommand()}
                            aria-label={t('machinePairing.copyCommand', 'Copy command')}
                          >
                            <Copy {...stylex.props(styles.icon14)} aria-hidden="true" />
                          </Button>
                        }
                      />
                      <Tooltip.Content>
                        {t('machinePairing.copyCommand', 'Copy command')}
                      </Tooltip.Content>
                    </Tooltip.Root>
                  </div>

                  {remainingMs !== null ? (
                    <p {...stylex.props(styles.expiryRow)}>
                      <Clock {...stylex.props(styles.icon14)} aria-hidden="true" />
                      {t('machinePairing.expiresIn', 'Expires in {{time}}', {
                        time: formatRemainingTime(remainingMs),
                      })}
                    </p>
                  ) : null}
                </div>
              </>
            ) : props.status === 'claimed' ? (
              <div {...stylex.props(styles.centered)}>
                <Spinner diameter="calc(var(--spacing) * 5)" aria-hidden="true" />
                <p {...stylex.props(styles.cardTitle)}>
                  {t('machinePairing.claimed', 'Machine is signing in')}
                </p>
                <p {...stylex.props(styles.mutedText)}>
                  {t('machinePairing.preparingAgents', 'Preparing agent configuration…')}
                </p>
              </div>
            ) : props.status === 'cancelled' || props.status === 'expired' ? (
              <div {...stylex.props(styles.centered)}>
                <p {...stylex.props(styles.mutedText)}>
                  {props.status === 'cancelled'
                    ? t('machinePairing.cancelled', 'This connection request was cancelled.')
                    : t('machinePairing.expired', 'This connection request has expired.')}
                </p>
                <Button variant="secondary" onClick={props.onRetry}>
                  {t('machinePairing.createNew', 'Create a new request')}
                </Button>
              </div>
            ) : null}

            {props.status === 'pending' ? (
              <Dialog.Footer>
                <div {...stylex.props(styles.footerRow)}>
                  <span {...stylex.props(styles.attribution)}>
                    {t('pairing.local.attribution', 'Multi-device interconnection powered by LodyNest')}
                  </span>
                  <Button variant="ghost" disabled={cancelling} onClick={() => void handleCancel()}>
                    {t('machinePairing.cancelRequest', 'Cancel connection request')}
                  </Button>
                </div>
              </Dialog.Footer>
            ) : null}
          </div>
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
}
