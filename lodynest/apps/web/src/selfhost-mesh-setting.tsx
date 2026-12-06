import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Globe,
  KeyRound,
  Laptop,
  Network,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Square,
  Trash2,
  UserPlus,
  Users,
  Wifi,
  X,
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
import { Input } from '@lody/ui/input';
import { Spinner } from '@lody/ui/spinner';
import { Switch } from '@lody/ui/switch';
import {
  CompactRow,
  CompactSection,
  SettingsEmptyList,
} from '@/components/settings/compact-layout';
import { SettingsPageLead } from '@/components/settings/settings-page-header';
import { settingContainerClass } from '@/components/settings';
import {
  getDesktopBridge,
  type DesktopMeshStateSnapshot,
} from './desktop-bridge';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';

ensureLodyNestI18nOverlay();

const MONO = 'var(--font-mono, ui-monospace, monospace)';
const LAN_SHORT_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{4}-?[0-9A-HJKMNP-TV-Z]{4}$/i;

type SetupTab = 'personal' | 'team' | 'join';
type DetectedJoinKind = 'pair' | 'invite' | 'lan' | 'unknown' | null;

function detectJoinInputKind(raw: string): DetectedJoinKind {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('lodynest://pair/v1')) return 'pair';
  if (trimmed.startsWith('lodynest://invite/v1')) return 'invite';
  if (LAN_SHORT_CODE_RE.test(trimmed)) return 'lan';
  return 'unknown';
}

const styles = stylex.create({
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[4],
  },
  // Native Apple-HIG grouped hero card (matches Data Migration)
  heroCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[4],
    padding: '20px',
    borderRadius: radius.large,
    cornerShape: corner.shape,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: colors.elevatedBackground,
    boxShadow: shadow.card,
  },
  segmentedTrack3: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: '4px',
    padding: '4px',
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    backgroundColor: colors.trayBackground,
  },
  segmentedTrack2: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '4px',
    padding: '4px',
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    backgroundColor: colors.trayBackground,
  },
  segmentedItem: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[1.5],
    borderWidth: 0,
    borderRadius: radius.small,
    cornerShape: corner.shape,
    paddingBlock: '7px',
    paddingInline: space[3],
    margin: 0,
    backgroundColor: 'transparent',
    color: colors.secondaryLabel,
    fontFamily: 'inherit',
    fontSize: uiText.subheadlineSize,
    fontWeight: 500,
    cursor: 'pointer',
    outlineStyle: 'none',
    boxShadow: {
      default: 'none',
      ':focus-visible': `0 0 0 ${focus.ringWidth} ${colors.accent}`,
    },
    transitionProperty: 'background-color, color, box-shadow',
    transitionDuration: duration.fast,
    transitionTimingFunction: ease.standard,
  },
  segmentedItemActive: {
    backgroundColor: colors.trayRaised,
    color: colors.label,
    fontWeight: 600,
    boxShadow: shadow.card,
  },
  panelIntro: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[1],
  },
  panelTitle: {
    margin: 0,
    fontSize: uiText.bodySize,
    lineHeight: uiText.bodyLeading,
    fontWeight: 600,
    color: colors.label,
  },
  panelDesc: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
  },
  // Labeled fields & symmetrical 2-column grid
  formStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[3],
  },
  formGrid2: {
    display: 'grid',
    gridTemplateColumns: {
      default: 'minmax(0, 1fr)',
      '@media (min-width: 520px)': 'repeat(2, minmax(0, 1fr))',
    },
    gap: space[3],
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    minWidth: 0,
  },
  fieldHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
  },
  fieldLabel: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    fontWeight: 500,
    color: colors.secondaryLabel,
  },
  inputFull: {
    width: '100%',
  },
  // Disclosure toggle button (matches Data Migration / Server advanced row)
  disclosureBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    borderWidth: 0,
    padding: 0,
    margin: 0,
    backgroundColor: 'transparent',
    color: colors.secondaryLabel,
    fontFamily: 'inherit',
    fontSize: uiText.footnoteSize,
    fontWeight: 500,
    cursor: 'pointer',
    alignSelf: 'flex-start',
  },
  disclosurePanel: {
    paddingTop: space[2],
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.separator,
  },
  // Footer action row inside cards
  cardFooter: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
    paddingTop: space[3],
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.separator,
  },
  cardFooterEnd: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: space[2],
  },
  // Running Node Hero header & metrics grid
  statusHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[3],
  },
  statusIdentity: {
    display: 'flex',
    alignItems: 'center',
    gap: space[3],
    minWidth: 0,
    flex: 1,
  },
  nodeIconFrame: {
    width: '36px',
    height: '36px',
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    backgroundColor: colors.secondaryBackground,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: colors.label,
    flexShrink: 0,
  },
  nodeTitleBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
  },
  nodeTitleRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space[2],
  },
  nodeTitle: {
    margin: 0,
    fontSize: uiText.bodySize,
    lineHeight: uiText.bodyLeading,
    fontWeight: 600,
    color: colors.label,
  },
  statusLine: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
  },
  statusDot: {
    width: '7px',
    height: '7px',
    borderRadius: radius.full,
    cornerShape: corner.round,
    display: 'inline-block',
    flexShrink: 0,
  },
  dotRunning: { backgroundColor: colors.success },
  dotStopped: { backgroundColor: colors.tertiaryLabel },
  modeBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: radius.full,
    cornerShape: corner.round,
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    fontWeight: 600,
    backgroundColor: colors.secondaryBackground,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    color: colors.secondaryLabel,
  },
  modeBadgeActive: {
    backgroundColor: `color-mix(in oklab, ${colors.success} 12%, transparent)`,
    borderColor: `color-mix(in oklab, ${colors.success} 30%, transparent)`,
    color: colors.success,
  },
  modeBadgeAccent: {
    backgroundColor: `color-mix(in oklab, ${colors.accent} 12%, transparent)`,
    borderColor: `color-mix(in oklab, ${colors.accent} 28%, transparent)`,
    color: colors.accent,
  },
  modeBadgeWarn: {
    backgroundColor: `color-mix(in oklab, ${colors.destructive} 12%, transparent)`,
    borderColor: `color-mix(in oklab, ${colors.destructive} 28%, transparent)`,
    color: colors.destructive,
  },
  metricsGrid: {
    display: 'grid',
    gridTemplateColumns: {
      default: 'repeat(2, minmax(0, 1fr))',
      '@media (min-width: 560px)': 'repeat(4, minmax(0, 1fr))',
    },
    gap: space[2],
  },
  metricTile: {
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: space[1],
    paddingBlock: '10px',
    paddingInline: space[3],
    borderRadius: radius.small,
    cornerShape: corner.shape,
    backgroundColor: colors.secondaryBackground,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    minWidth: 0,
  },
  metricTileClickable: {
    width: '100%',
    margin: 0,
    cursor: 'pointer',
    textAlign: 'left',
    fontFamily: 'inherit',
    outlineStyle: 'none',
    backgroundColor: {
      default: colors.secondaryBackground,
      ':hover': colors.hoverFill,
    },
    boxShadow: {
      default: 'none',
      ':focus-visible': `0 0 0 ${focus.ringWidth} ${colors.accent}`,
    },
    transitionProperty: 'background-color, box-shadow',
    transitionDuration: duration.fast,
    transitionTimingFunction: ease.standard,
  },
  metricLabel: {
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    color: colors.tertiaryLabel,
  },
  metricValue: {
    fontFamily: MONO,
    fontSize: uiText.subheadlineSize,
    lineHeight: uiText.subheadlineLeading,
    fontWeight: 600,
    color: colors.label,
    fontVariantNumeric: 'tabular-nums',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Boxed section inner pad for non-CompactRow blocks
  sectionBlock: {
    paddingBlock: space[3],
    paddingInline: space[4],
    display: 'flex',
    flexDirection: 'column',
    gap: space[3],
  },
  // Active Pairing highlight box
  pairingBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[3],
    padding: space[4],
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    backgroundColor: colors.secondaryBackground,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
  },
  shortCodeBanner: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
    paddingBlock: space[3],
    paddingInline: space[3],
    borderRadius: radius.small,
    cornerShape: corner.shape,
    backgroundColor: colors.background,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
  },
  shortCodeText: {
    fontFamily: MONO,
    fontSize: '20px',
    fontWeight: 700,
    letterSpacing: '0.16em',
    color: colors.label,
    fontVariantNumeric: 'tabular-nums',
  },
  monoBoxRow: {
    display: 'flex',
    alignItems: 'center',
    gap: space[2],
    paddingBlock: space[2],
    paddingInline: space[3],
    borderRadius: radius.small,
    cornerShape: corner.shape,
    backgroundColor: colors.background,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
  },
  monoBoxText: {
    flex: 1,
    minWidth: 0,
    fontFamily: MONO,
    fontSize: uiText.captionSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
    wordBreak: 'break-all',
  },
  // Semantic alerts (error, success, risk warning)
  alertBanner: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: space[2],
    paddingBlock: '10px',
    paddingInline: space[3],
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    borderWidth: '1px',
    borderStyle: 'solid',
  },
  alertLeft: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: space[2],
    minWidth: 0,
    flex: 1,
  },
  alertError: {
    backgroundColor: `color-mix(in oklab, ${colors.destructive} 10%, transparent)`,
    borderColor: `color-mix(in oklab, ${colors.destructive} 28%, transparent)`,
    color: colors.destructive,
  },
  alertSuccess: {
    backgroundColor: `color-mix(in oklab, ${colors.success} 10%, transparent)`,
    borderColor: `color-mix(in oklab, ${colors.success} 28%, transparent)`,
    color: colors.label,
  },
  alertWarning: {
    backgroundColor: `color-mix(in oklab, ${colors.warning} 12%, transparent)`,
    borderColor: `color-mix(in oklab, ${colors.warning} 32%, transparent)`,
    color: colors.label,
  },
  // Device icon leading square inside CompactRow
  deviceIconBadge: {
    width: '30px',
    height: '30px',
    borderRadius: radius.small,
    cornerShape: corner.shape,
    backgroundColor: colors.secondaryBackground,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: colors.secondaryLabel,
    flexShrink: 0,
  },
  inlineRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space[2],
  },
  inlineInputRow: {
    display: 'flex',
    alignItems: 'center',
    gap: space[2],
    width: '100%',
  },
  flexGrow: {
    flex: 1,
    minWidth: 0,
  },
  memberChips: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space[1.5],
  },
  chipButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1],
    paddingBlock: '3px',
    paddingInline: space[2],
    borderRadius: radius.full,
    cornerShape: corner.round,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: colors.secondaryBackground,
    color: colors.secondaryLabel,
    fontFamily: 'inherit',
    fontSize: uiText.captionSize,
    cursor: 'pointer',
  },
  chipButtonSelected: {
    borderColor: colors.accent,
    color: colors.accent,
    backgroundColor: `color-mix(in oklab, ${colors.accent} 10%, transparent)`,
  },
  switchList: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[1],
    paddingBlock: space[1],
    paddingInline: space[3],
    borderRadius: radius.small,
    cornerShape: corner.shape,
    backgroundColor: colors.secondaryBackground,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
  },
  footerAttribution: {
    margin: 0,
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    color: colors.tertiaryLabel,
  },
  icon14: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
  },
  icon16: {
    width: '16px',
    height: '16px',
    flexShrink: 0,
  },
});

export function LodyNestMeshSettingsBody(): React.ReactElement {
  const { t } = useTranslation();
  const bridge = getDesktopBridge();
  const [snap, setSnap] = useState<DesktopMeshStateSnapshot | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismissedSnapError, setDismissedSnapError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Setup & disclosure state
  const [setupTab, setSetupTab] = useState<SetupTab>('personal');
  const [showPersonalAdvanced, setShowPersonalAdvanced] = useState(false);
  const [showUpgradeForm, setShowUpgradeForm] = useState(false);
  const [showJoinInRunning, setShowJoinInRunning] = useState(false);
  const [showGrantBuilder, setShowGrantBuilder] = useState(false);

  // Personal / Team creation & upgrade form state
  const [portInput, setPortInput] = useState('8787');
  const [personalDeviceName, setPersonalDeviceName] = useState('');
  const [networkName, setNetworkName] = useState('');
  const [teamEmail, setTeamEmail] = useState('');
  const [teamPassword, setTeamPassword] = useState('');

  // Unified Join input (accepts lodynest://pair/v1, LAN short code, or lodynest://invite/v1)
  const [joinCode, setJoinCode] = useState('');
  const [joinRole, setJoinRole] = useState<'personal' | 'headless-host'>('personal');
  const [joinEmail, setJoinEmail] = useState('');
  const [joinPassword, setJoinPassword] = useState('');

  // Connection address & inbound scope form state (defaults to LAN-only)
  const [allowLan, setAllowLan] = useState(true);
  const [lanAddressInput, setLanAddressInput] = useState('');
  const [allowTailscale, setAllowTailscale] = useState(false);
  const [tailscaleAddressInput, setTailscaleAddressInput] = useState('');
  const [allowPublic, setAllowPublic] = useState(false);
  const [publicAddressInput, setPublicAddressInput] = useState('');
  const [addressFormInitialized, setAddressFormInitialized] = useState(false);

  // Team Invite & Grant builder
  const [inviteEmail, setInviteEmail] = useState('');
  const [generatedInviteUri, setGeneratedInviteUri] = useState<string | null>(null);
  const [grantTargetAccount, setGrantTargetAccount] = useState('');
  const [grantWorkspaceId, setGrantWorkspaceId] = useState('');
  const [grantSessionId, setGrantSessionId] = useState('');
  const [grantAllowExecute, setGrantAllowExecute] = useState(false);
  const [grantRelayOnly, setGrantRelayOnly] = useState(true);
  const [grantIncludeFuture, setGrantIncludeFuture] = useState(false);

  // LodyNest Web (8787 Mesh Native Web) form state
  const [showWebPanel, setShowWebPanel] = useState(false);
  const [webPasswordInput, setWebPasswordInput] = useState('');
  const [webRpIdInput, setWebRpIdInput] = useState('');
  const [webCertPathInput, setWebCertPathInput] = useState('');
  const [webKeyPathInput, setWebKeyPathInput] = useState('');
  const [generatedEnrollUrl, setGeneratedEnrollUrl] = useState<string | null>(null);
  const [confirmWebReset, setConfirmWebReset] = useState(false);

  useEffect(() => {
    if (!bridge?.getMeshState) return;
    let active = true;
    void bridge.getMeshState().then((s) => {
      if (!active) return;
      setSnap(s);
      if (s?.preferences?.port) setPortInput(String(s.preferences.port));
      if (s?.preferences?.deviceName) setPersonalDeviceName(s.preferences.deviceName);
      if (s?.connectionAddresses) {
        setAllowLan(s.connectionAddresses.allowLan);
        setLanAddressInput(s.connectionAddresses.lanAddress ?? '');
        setAllowTailscale(s.connectionAddresses.allowTailscale);
        setTailscaleAddressInput(s.connectionAddresses.tailscaleAddress ?? '');
        setAllowPublic(s.connectionAddresses.allowPublic);
        setPublicAddressInput(s.connectionAddresses.publicAddress ?? '');
        setAddressFormInitialized(true);
      }
      if (s?.web) {
        setWebRpIdInput(s.web.passkeyRpId ?? '');
        setWebCertPathInput(s.web.customTlsCertPath ?? '');
        setWebKeyPathInput(s.web.customTlsKeyPath ?? '');
        if (s.web.enabled) setShowWebPanel(true);
      }
    });
    const unsub = bridge.onMeshStateChange?.((next) => {
      if (active) setSnap(next);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, [bridge]);

  // Clear expired activePairing banners automatically once expiresAt passes
  useEffect(() => {
    const expiresAt = snap?.activePairing?.expiresAt;
    if (!expiresAt) return undefined;
    const remainingMs = expiresAt - Date.now();
    if (remainingMs <= 0) {
      setSnap((cur) => (cur ? { ...cur, activePairing: null } : cur));
      return undefined;
    }
    const timer = setTimeout(() => {
      setSnap((cur) => (cur ? { ...cur, activePairing: null } : cur));
      void bridge?.getMeshState?.().then((next) => {
        if (next) setSnap(next);
      });
    }, remainingMs + 250);
    return () => clearTimeout(timer);
  }, [snap?.activePairing?.expiresAt, bridge]);

  const effectiveError =
    error ?? (snap?.lastError && snap.lastError !== dismissedSnapError ? snap.lastError : null);

  const busy = busyAction !== null;
  const joinKind = useMemo(() => detectJoinInputKind(joinCode), [joinCode]);
  const isTeamInviteInput = joinKind === 'invite';

  const parsedPort = useMemo(() => {
    const n = Number(portInput.trim());
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
  }, [portInput]);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const runAction = async (actionKey: string, fn: () => Promise<void>) => {
    setBusyAction(actionKey);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const activeDevicesCount = useMemo(
    () => (snap ? snap.devices.filter((d) => d.active).length : 0),
    [snap]
  );

  const otherTeamMembers = useMemo(
    () =>
      snap
        ? snap.members.filter((m) => m.active && m.accountId !== snap.accountId)
        : [],
    [snap]
  );

  const activeGrants = useMemo(
    () => (snap ? snap.grants.filter((g) => !g.revoked) : []),
    [snap]
  );

  const syncAddressFormFromSnapshot = (next: DesktopMeshStateSnapshot | null | undefined) => {
    if (!next?.connectionAddresses) return;
    setAllowLan(next.connectionAddresses.allowLan);
    setLanAddressInput(next.connectionAddresses.lanAddress ?? '');
    setAllowTailscale(next.connectionAddresses.allowTailscale);
    setTailscaleAddressInput(next.connectionAddresses.tailscaleAddress ?? '');
    setAllowPublic(next.connectionAddresses.allowPublic);
    setPublicAddressInput(next.connectionAddresses.publicAddress ?? '');
    setAddressFormInitialized(true);
  };

  const savedAddr = snap?.connectionAddresses ?? {
    allowLan: true,
    allowTailscale: false,
    allowPublic: false,
  };

  const addressesDirty = useMemo(() => {
    if (!addressFormInitialized) return false;
    return (
      allowLan !== savedAddr.allowLan ||
      lanAddressInput.trim() !== (savedAddr.lanAddress ?? '') ||
      allowTailscale !== savedAddr.allowTailscale ||
      tailscaleAddressInput.trim() !== (savedAddr.tailscaleAddress ?? '') ||
      allowPublic !== savedAddr.allowPublic ||
      publicAddressInput.trim() !== (savedAddr.publicAddress ?? '')
    );
  }, [
    addressFormInitialized,
    allowLan,
    lanAddressInput,
    allowTailscale,
    tailscaleAddressInput,
    allowPublic,
    publicAddressInput,
    savedAddr.allowLan,
    savedAddr.lanAddress,
    savedAddr.allowTailscale,
    savedAddr.tailscaleAddress,
    savedAddr.allowPublic,
    savedAddr.publicAddress,
  ]);

  const addressValidationError = useMemo(() => {
    if (!allowLan && !allowTailscale && !allowPublic) {
      return t('settings.mesh.addressValidationAtLeastOne');
    }
    if (allowTailscale && !tailscaleAddressInput.trim()) {
      return t('settings.mesh.addressValidationTailscaleRequired');
    }
    if (allowPublic && !publicAddressInput.trim()) {
      return t('settings.mesh.addressValidationPublicRequired');
    }
    return null;
  }, [allowLan, allowTailscale, tailscaleAddressInput, allowPublic, publicAddressInput, t]);

  const isSavedLanOnly =
    savedAddr.allowLan &&
    !savedAddr.lanAddress &&
    !savedAddr.allowTailscale &&
    !savedAddr.allowPublic;

  const activeScopeSummary = useMemo(() => {
    const parts: string[] = [];
    if (savedAddr.allowLan) parts.push(t('settings.mesh.scopeLanBadge'));
    if (savedAddr.allowTailscale && savedAddr.tailscaleAddress) {
      parts.push(t('settings.mesh.scopeTailscaleBadge'));
    }
    if (savedAddr.allowPublic && savedAddr.publicAddress) {
      parts.push(t('settings.mesh.scopePublicBadge'));
    }
    if (parts.length === 1 && savedAddr.allowLan) {
      return t('settings.mesh.scopeLanOnlyBadge');
    }
    return parts.join(' · ') || t('settings.mesh.scopeLanOnlyBadge');
  }, [savedAddr, t]);

  const renderConnectionAddressesSection = () => {
    const detectedLans = snap?.detectedLanIpv4s ?? [];
    const detectedTs = snap?.detectedTailscaleIpv4s ?? [];
    const resolvedEndpoints = snap?.resolvedEndpoints ?? [];

    return (
      <CompactSection
        title={t('settings.mesh.addressSection')}
        headerRight={
          <span
            {...stylex.props(
              styles.modeBadge,
              savedAddr.allowPublic || savedAddr.allowTailscale
                ? styles.modeBadgeAccent
                : styles.modeBadgeActive
            )}
          >
            {activeScopeSummary}
          </span>
        }
        boxed
      >
        <div {...stylex.props(styles.sectionBlock)}>
          <p {...stylex.props(styles.panelDesc)}>{t('settings.mesh.addressLead')}</p>
        </div>

        {/* LAN (Default enabled) */}
        <CompactRow
          leading={
            <span {...stylex.props(styles.deviceIconBadge)}>
              <Wifi {...stylex.props(styles.icon14)} aria-hidden="true" />
            </span>
          }
          label={t('settings.mesh.lanAccessLabel')}
          helper={
            detectedLans.length > 0
              ? `${t('settings.mesh.lanAccessDetectedHelper')} ${detectedLans.join(', ')}`
              : t('settings.mesh.lanAccessNoIpHelper')
          }
        >
          <Switch checked={allowLan} onCheckedChange={setAllowLan} />
        </CompactRow>

        {allowLan ? (
          <div {...stylex.props(styles.sectionBlock)}>
            <div {...stylex.props(styles.fieldGroup)}>
              <label {...stylex.props(styles.fieldLabel)}>
                {t('settings.mesh.lanAddressLabel')}
              </label>
              <Input
                size="small"
                xstyle={styles.inputFull}
                placeholder={t('settings.mesh.lanAddressPlaceholder')}
                value={lanAddressInput}
                onChange={(e) => setLanAddressInput(e.target.value)}
              />
            </div>
          </div>
        ) : null}

        {/* Tailscale (Opt-in with explicit IP/MagicDNS) */}
        <CompactRow
          leading={
            <span {...stylex.props(styles.deviceIconBadge)}>
              <Network {...stylex.props(styles.icon14)} aria-hidden="true" />
            </span>
          }
          label={t('settings.mesh.tailscaleAccessLabel')}
          helper={t('settings.mesh.tailscaleAccessHelper')}
        >
          <Switch checked={allowTailscale} onCheckedChange={setAllowTailscale} />
        </CompactRow>

        {allowTailscale ? (
          <div {...stylex.props(styles.sectionBlock)}>
            <div {...stylex.props(styles.fieldGroup)}>
              <div {...stylex.props(styles.fieldHeader)}>
                <label {...stylex.props(styles.fieldLabel)}>
                  {t('settings.mesh.tailscaleAddressLabel')}
                </label>
                {detectedTs.length > 0 ? (
                  <div {...stylex.props(styles.memberChips)}>
                    {detectedTs.map((ip) => (
                      <button
                        key={ip}
                        type="button"
                        onClick={() => setTailscaleAddressInput(ip)}
                        {...stylex.props(
                          styles.chipButton,
                          tailscaleAddressInput.trim() === ip && styles.chipButtonSelected
                        )}
                      >
                        {t('settings.mesh.useDetectedTailscale')}: {ip}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <Input
                size="small"
                xstyle={styles.inputFull}
                placeholder={t('settings.mesh.tailscaleAddressPlaceholder')}
                value={tailscaleAddressInput}
                onChange={(e) => setTailscaleAddressInput(e.target.value)}
              />
            </div>
          </div>
        ) : null}

        {/* Public (Opt-in with explicit Public Domain / IP) */}
        <CompactRow
          leading={
            <span {...stylex.props(styles.deviceIconBadge)}>
              <Globe {...stylex.props(styles.icon14)} aria-hidden="true" />
            </span>
          }
          label={t('settings.mesh.publicAccessLabel')}
          helper={t('settings.mesh.publicAccessHelper')}
        >
          <Switch checked={allowPublic} onCheckedChange={setAllowPublic} />
        </CompactRow>

        {allowPublic ? (
          <div {...stylex.props(styles.sectionBlock)}>
            <div {...stylex.props(styles.fieldGroup)}>
              <label {...stylex.props(styles.fieldLabel)}>
                {t('settings.mesh.publicAddressLabel')}
              </label>
              <Input
                size="small"
                xstyle={styles.inputFull}
                placeholder={t('settings.mesh.publicAddressPlaceholder')}
                value={publicAddressInput}
                onChange={(e) => setPublicAddressInput(e.target.value)}
              />
            </div>
          </div>
        ) : null}

        {/* Active Resolved Endpoints */}
        {resolvedEndpoints.length > 0 ? (
          <div {...stylex.props(styles.sectionBlock)}>
            <span {...stylex.props(styles.fieldLabel)}>
              {t('settings.mesh.activeEndpointsLabel')}
            </span>
            {resolvedEndpoints.map((ep) => {
              const kindLabel =
                ep.kind === 'tailscale'
                  ? t('settings.mesh.scopeTailscaleBadge')
                  : ep.kind === 'public'
                    ? t('settings.mesh.scopePublicBadge')
                    : t('settings.mesh.scopeLanBadge');
              const copyKey = `ep-${ep.origin}`;
              return (
                <div key={ep.origin} {...stylex.props(styles.monoBoxRow)}>
                  <span
                    {...stylex.props(
                      styles.modeBadge,
                      ep.kind === 'lan' ? styles.modeBadgeActive : styles.modeBadgeAccent
                    )}
                  >
                    {kindLabel}
                  </span>
                  <span {...stylex.props(styles.monoBoxText)}>{ep.origin}</span>
                  <Button
                    size="mini"
                    variant="secondary"
                    onClick={() => void copyValue(copyKey, ep.origin)}
                  >
                    {copiedKey === copyKey ? (
                      <Check {...stylex.props(styles.icon14)} />
                    ) : (
                      <Copy {...stylex.props(styles.icon14)} />
                    )}
                  </Button>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Validation + Save / Reset Footer */}
        <div {...stylex.props(styles.sectionBlock)}>
          {addressValidationError ? (
            <div {...stylex.props(styles.alertBanner, styles.alertWarning)}>
              <div {...stylex.props(styles.alertLeft)}>
                <AlertCircle {...stylex.props(styles.icon16)} aria-hidden="true" />
                <span>{addressValidationError}</span>
              </div>
            </div>
          ) : null}

          <div {...stylex.props(styles.cardFooterEnd)}>
            {!isSavedLanOnly ? (
              <Button
                size="small"
                variant="ghost"
                disabled={busy || !bridge?.updateMeshConnectionAddresses}
                onClick={() =>
                  void runAction('reset-addresses', async () => {
                    const next = await bridge?.updateMeshConnectionAddresses?.({
                      allowLan: true,
                      lanAddress: '',
                      allowTailscale: false,
                      tailscaleAddress: '',
                      allowPublic: false,
                      publicAddress: '',
                    });
                    if (next) {
                      setSnap(next);
                      syncAddressFormFromSnapshot(next);
                    }
                    setNotice(t('settings.mesh.addressesSavedNotice'));
                  })
                }
              >
                {t('settings.mesh.resetLanOnlyButton')}
              </Button>
            ) : null}
            <Button
              size="small"
              variant="primary"
              disabled={
                busy ||
                !addressesDirty ||
                Boolean(addressValidationError) ||
                !bridge?.updateMeshConnectionAddresses
              }
              onClick={() =>
                void runAction('save-addresses', async () => {
                  const next = await bridge?.updateMeshConnectionAddresses?.({
                    allowLan,
                    lanAddress: lanAddressInput.trim(),
                    allowTailscale,
                    tailscaleAddress: allowTailscale ? tailscaleAddressInput.trim() : '',
                    allowPublic,
                    publicAddress: allowPublic ? publicAddressInput.trim() : '',
                  });
                  if (next) {
                    setSnap(next);
                    syncAddressFormFromSnapshot(next);
                  }
                  setNotice(t('settings.mesh.addressesSavedNotice'));
                })
              }
            >
              {busyAction === 'save-addresses' ? (
                <Spinner size="small" />
              ) : (
                <ShieldCheck {...stylex.props(styles.icon14)} aria-hidden="true" />
              )}
              {t('settings.mesh.saveAddressesButton')}
            </Button>
          </div>
        </div>
      </CompactSection>
    );
  };

  const renderWebAccessSection = () => {
    const web = snap?.web;
    if (!web) return null;
    const verifiedPasskeys = web.passkeys.filter((p) => p.verifiedAssertion);
    const canTogglePasskeyOnly = web.authMode === 'passkey-only' || verifiedPasskeys.length > 0;
    const isIpRpId = /^(\d{1,3}\.){3}\d{1,3}$/.test(webRpIdInput.trim()) || webRpIdInput.includes(':');

    return (
      <CompactSection title={t('settings.mesh.webSection')} boxed>
        <div {...stylex.props(styles.sectionBlock)}>
          <div {...stylex.props(styles.fieldHeader)}>
            <button
              type="button"
              onClick={() => setShowWebPanel((v) => !v)}
              {...stylex.props(styles.disclosureBtn)}
            >
              {showWebPanel ? (
                <ChevronDown {...stylex.props(styles.icon14)} />
              ) : (
                <ChevronRight {...stylex.props(styles.icon14)} />
              )}
              <Globe {...stylex.props(styles.icon14)} aria-hidden="true" />
              {t('settings.mesh.webToggleLabel')}
            </button>
            <span
              {...stylex.props(
                styles.modeBadge,
                web.enabled ? styles.modeBadgeActive : undefined
              )}
            >
              {web.enabled
                ? t('settings.mesh.webEnabledBadge')
                : t('settings.mesh.webDisabledBadge')}
            </span>
          </div>

          <p {...stylex.props(styles.panelDesc)}>{t('settings.mesh.webLead')}</p>

          {showWebPanel ? (
            <div {...stylex.props(styles.formStack)}>
              {/* Enable / Disable + Password */}
              <div {...stylex.props(styles.formGrid2)}>
                <div {...stylex.props(styles.fieldGroup)}>
                  <label {...stylex.props(styles.fieldLabel)}>
                    {t('settings.mesh.webPasswordLabel')}
                  </label>
                  <Input
                    size="small"
                    type="password"
                    xstyle={styles.inputFull}
                    placeholder={t('settings.mesh.webPasswordPlaceholder')}
                    value={webPasswordInput}
                    onChange={(e) => setWebPasswordInput(e.target.value)}
                  />
                </div>
                <div {...stylex.props(styles.fieldGroup)}>
                  <label {...stylex.props(styles.fieldLabel)}>
                    {t('settings.mesh.webPasskeyRpIdLabel')}
                  </label>
                  <Input
                    size="small"
                    xstyle={styles.inputFull}
                    placeholder={t('settings.mesh.webPasskeyRpIdPlaceholder')}
                    value={webRpIdInput}
                    onChange={(e) => setWebRpIdInput(e.target.value)}
                  />
                </div>
              </div>

              {isIpRpId ? (
                <div {...stylex.props(styles.alertBanner, styles.alertWarning)}>
                  <div {...stylex.props(styles.alertLeft)}>
                    <ShieldAlert {...stylex.props(styles.icon16)} aria-hidden="true" />
                    <span>{t('settings.mesh.webPasskeyRpIdHint')}</span>
                  </div>
                </div>
              ) : (
                <p {...stylex.props(styles.panelDesc)}>{t('settings.mesh.webPasskeyRpIdHint')}</p>
              )}

              <div {...stylex.props(styles.cardFooterEnd)}>
                {web.enabled ? (
                  <>
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={busy || webPasswordInput.length < 8 || !bridge?.setMeshWebPassword}
                      onClick={() =>
                        void runAction('web-password', async () => {
                          const next = await bridge?.setMeshWebPassword?.(webPasswordInput);
                          if (next) setSnap(next);
                          setWebPasswordInput('');
                          setNotice(t('settings.mesh.webSavedNotice'));
                        })
                      }
                    >
                      {t('settings.mesh.webUpdatePasswordButton')}
                    </Button>
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={busy || isIpRpId || !bridge?.setMeshWebPasskeyRpConfig}
                      onClick={() =>
                        void runAction('web-rpid', async () => {
                          const next = await bridge?.setMeshWebPasskeyRpConfig?.({
                            rpId: webRpIdInput.trim() || null,
                          });
                          if (next) setSnap(next);
                          setNotice(t('settings.mesh.webSavedNotice'));
                        })
                      }
                    >
                      {t('settings.mesh.webSaveRpIdButton')}
                    </Button>
                    <Button
                      size="small"
                      variant="ghost"
                      tone="destructive"
                      disabled={busy || !bridge?.disableMeshWeb}
                      onClick={() =>
                        void runAction('web-disable', async () => {
                          const next = await bridge?.disableMeshWeb?.();
                          if (next) setSnap(next);
                          setGeneratedEnrollUrl(null);
                          setNotice(t('settings.mesh.webSavedNotice'));
                        })
                      }
                    >
                      {t('settings.mesh.webDisableButton')}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={
                        busy ||
                        !webRpIdInput.trim() ||
                        isIpRpId ||
                        !bridge?.enableMeshWeb
                      }
                      onClick={() =>
                        void runAction('web-enable-passkey-only', async () => {
                          const res = await bridge?.enableMeshWeb?.({
                            passkeyOnly: true,
                            rpId: webRpIdInput.trim(),
                          });
                          if (res?.snapshot) setSnap(res.snapshot);
                          if (res?.enrollUrl) setGeneratedEnrollUrl(res.enrollUrl);
                          setNotice(t('settings.mesh.webSavedNotice'));
                        })
                      }
                    >
                      {t('settings.mesh.webPasskeyOnlyInitialButton')}
                    </Button>
                    <Button
                      size="small"
                      variant="primary"
                      disabled={
                        busy ||
                        (!web.hasPassword && webPasswordInput.length < 8) ||
                        !bridge?.enableMeshWeb
                      }
                      onClick={() =>
                        void runAction('web-enable', async () => {
                          const res = await bridge?.enableMeshWeb?.({
                            ...(webPasswordInput ? { password: webPasswordInput } : {}),
                            ...(webRpIdInput.trim() && !isIpRpId ? { rpId: webRpIdInput.trim() } : {}),
                          });
                          if (res?.snapshot) setSnap(res.snapshot);
                          setWebPasswordInput('');
                          setNotice(t('settings.mesh.webSavedNotice'));
                        })
                      }
                    >
                      {t('settings.mesh.webEnableButton')}
                    </Button>
                  </>
                )}
              </div>

              {/* Web URLs + Bootstrap CA URL */}
              {web.enabled && web.urls.length > 0 ? (
                <div {...stylex.props(styles.fieldGroup)}>
                  <span {...stylex.props(styles.fieldLabel)}>
                    {t('settings.mesh.webUrlsLabel')}
                  </span>
                  {web.urls.map((url) => (
                    <div key={url} {...stylex.props(styles.monoBoxRow)}>
                      <span {...stylex.props(styles.monoBoxText)}>{url}</span>
                      <Button
                        size="mini"
                        variant="secondary"
                        onClick={() => void copyValue(`web-url-${url}`, url)}
                      >
                        {copiedKey === `web-url-${url}` ? (
                          <Check {...stylex.props(styles.icon14)} />
                        ) : (
                          <Copy {...stylex.props(styles.icon14)} />
                        )}
                      </Button>
                    </div>
                  ))}
                  {web.bootstrapUrl ? (
                    <div {...stylex.props(styles.monoBoxRow)}>
                      <span {...stylex.props(styles.monoBoxText)}>
                        {t('settings.mesh.webBootstrapLabel')}: {web.bootstrapUrl}
                      </span>
                      <Button
                        size="mini"
                        variant="secondary"
                        onClick={() => void copyValue('web-bootstrap', web.bootstrapUrl!)}
                      >
                        {copiedKey === 'web-bootstrap' ? (
                          <Check {...stylex.props(styles.icon14)} />
                        ) : (
                          <Copy {...stylex.props(styles.icon14)} />
                        )}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Passkeys & Passkey-Only Enforcement */}
              {web.enabled ? (
                <div {...stylex.props(styles.disclosurePanel)}>
                  <div {...stylex.props(styles.formStack)}>
                    <div {...stylex.props(styles.fieldHeader)}>
                      <span {...stylex.props(styles.fieldLabel)}>
                        {t('settings.mesh.webPasskeySection')} ({web.passkeys.length})
                      </span>
                      <Button
                        size="mini"
                        variant="secondary"
                        disabled={busy || !bridge?.createMeshWebEnrollLink}
                        onClick={() =>
                          void runAction('web-enroll-link', async () => {
                            const res = await bridge?.createMeshWebEnrollLink?.({
                              rpId: webRpIdInput.trim() || undefined,
                            });
                            if (res?.snapshot) setSnap(res.snapshot);
                            if (res?.enrollUrl) setGeneratedEnrollUrl(res.enrollUrl);
                          })
                        }
                      >
                        <Plus {...stylex.props(styles.icon14)} aria-hidden="true" />
                        {t('settings.mesh.webCreateEnrollLinkButton')}
                      </Button>
                    </div>

                    {generatedEnrollUrl ? (
                      <div {...stylex.props(styles.fieldGroup)}>
                        <span {...stylex.props(styles.fieldLabel)}>
                          {t('settings.mesh.webEnrollLinkLabel')}
                        </span>
                        <div {...stylex.props(styles.monoBoxRow)}>
                          <span {...stylex.props(styles.monoBoxText)}>{generatedEnrollUrl}</span>
                          <Button
                            size="mini"
                            variant="secondary"
                            onClick={() => void copyValue('web-enroll', generatedEnrollUrl)}
                          >
                            {copiedKey === 'web-enroll' ? (
                              <Check {...stylex.props(styles.icon14)} />
                            ) : (
                              <Copy {...stylex.props(styles.icon14)} />
                            )}
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    <div {...stylex.props(styles.switchList)}>
                      <CompactRow
                        inset={false}
                        label={t('settings.mesh.webPasskeyOnlyLabel')}
                        helper={t('settings.mesh.webPasskeyOnlyHelper')}
                      >
                        <Switch
                          checked={web.authMode === 'passkey-only'}
                          disabled={busy || !canTogglePasskeyOnly || !bridge?.setMeshWebAuthMode}
                          onCheckedChange={(checked) => {
                            if (checked) {
                              void runAction('web-passkey-only-on', async () => {
                                const next = await bridge?.setMeshWebAuthMode?.({
                                  mode: 'passkey-only',
                                });
                                if (next) setSnap(next);
                                setNotice(t('settings.mesh.webSavedNotice'));
                              });
                            } else if (webPasswordInput.length >= 8) {
                              void runAction('web-passkey-only-off', async () => {
                                const next = await bridge?.setMeshWebAuthMode?.({
                                  mode: 'password-and-passkey',
                                  newPassword: webPasswordInput,
                                });
                                if (next) setSnap(next);
                                setWebPasswordInput('');
                                setNotice(t('settings.mesh.webSavedNotice'));
                              });
                            } else {
                              setError(t('settings.mesh.webPasswordPlaceholder'));
                            }
                          }}
                        />
                      </CompactRow>
                    </div>

                    {web.passkeys.length === 0 ? (
                      <p {...stylex.props(styles.panelDesc)}>
                        {t('settings.mesh.webNoPasskeysHint')}
                      </p>
                    ) : (
                      (() => {
                        const verifiedPasskeyCount = web.passkeys.filter(
                          (item) => item.verifiedAssertion
                        ).length;
                        return web.passkeys.map((pk) => (
                          <CompactRow
                            key={pk.credentialId}
                            inset={false}
                            label={pk.label}
                            helper={`${pk.rpId} · ${
                              pk.verifiedAssertion
                                ? t('settings.mesh.webPasskeyVerifiedBadge')
                                : t('settings.mesh.webPasskeyPendingBadge')
                            }${pk.backedUp ? ` · ${t('settings.mesh.webPasskeySyncedBadge')}` : ''}`}
                          >
                            <Button
                              size="mini"
                              variant="ghost"
                              tone="destructive"
                              disabled={
                                busy ||
                                (web.authMode === 'passkey-only' &&
                                  pk.verifiedAssertion &&
                                  verifiedPasskeyCount <= 1) ||
                                !bridge?.revokeMeshWebPasskey
                              }
                              onClick={() =>
                                void runAction(`revoke-pk-${pk.credentialId}`, async () => {
                                  const next = await bridge?.revokeMeshWebPasskey?.(
                                    pk.credentialId
                                  );
                                  if (next) setSnap(next);
                                })
                              }
                            >
                              <Trash2 {...stylex.props(styles.icon14)} aria-hidden="true" />
                            </Button>
                          </CompactRow>
                        ));
                      })()
                    )}
                  </div>
                </div>
              ) : null}

              {/* Custom HTTPS TLS Cert */}
              <div {...stylex.props(styles.disclosurePanel)}>
                <div {...stylex.props(styles.formStack)}>
                  <span {...stylex.props(styles.fieldLabel)}>
                    {t('settings.mesh.webTlsSection')}
                  </span>
                  <p {...stylex.props(styles.panelDesc)}>
                    {t('settings.mesh.webTlsDefaultHint')}
                  </p>
                  <div {...stylex.props(styles.formGrid2)}>
                    <Input
                      size="small"
                      xstyle={styles.inputFull}
                      placeholder={t('settings.mesh.webTlsCertPlaceholder')}
                      value={webCertPathInput}
                      onChange={(e) => setWebCertPathInput(e.target.value)}
                    />
                    <Input
                      size="small"
                      xstyle={styles.inputFull}
                      placeholder={t('settings.mesh.webTlsKeyPlaceholder')}
                      value={webKeyPathInput}
                      onChange={(e) => setWebKeyPathInput(e.target.value)}
                    />
                  </div>
                  <div {...stylex.props(styles.cardFooterEnd)}>
                    {web.customTlsCertPath ? (
                      <Button
                        size="small"
                        variant="ghost"
                        disabled={busy || !bridge?.setMeshWebCustomTlsCert}
                        onClick={() =>
                          void runAction('web-cert-reset', async () => {
                            const next = await bridge?.setMeshWebCustomTlsCert?.({
                              certPath: null,
                              keyPath: null,
                            });
                            if (next) setSnap(next);
                            setWebCertPathInput('');
                            setWebKeyPathInput('');
                            setNotice(t('settings.mesh.webSavedNotice'));
                          })
                        }
                      >
                        {t('settings.mesh.webTlsResetButton')}
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={
                        busy ||
                        !webCertPathInput.trim() ||
                        !webKeyPathInput.trim() ||
                        !bridge?.setMeshWebCustomTlsCert
                      }
                      onClick={() =>
                        void runAction('web-cert-set', async () => {
                          const next = await bridge?.setMeshWebCustomTlsCert?.({
                            certPath: webCertPathInput.trim(),
                            keyPath: webKeyPathInput.trim(),
                          });
                          if (next) setSnap(next);
                          setNotice(t('settings.mesh.webSavedNotice'));
                        })
                      }
                    >
                      {t('settings.mesh.webTlsSaveButton')}
                    </Button>
                  </div>
                </div>
              </div>

              {/* Active Browser Sessions & Emergency Reset */}
              {web.enabled ? (
                <div {...stylex.props(styles.disclosurePanel)}>
                  <div {...stylex.props(styles.formStack)}>
                    <div {...stylex.props(styles.fieldHeader)}>
                      <span {...stylex.props(styles.fieldLabel)}>
                        {t('settings.mesh.webSessionsSection')} ({web.activeSessions.length})
                      </span>
                      <div {...stylex.props(styles.cardFooterEnd)}>
                        {web.activeSessions.length > 0 ? (
                          <Button
                            size="mini"
                            variant="ghost"
                            tone="destructive"
                            disabled={busy || !bridge?.revokeAllMeshWebSessions}
                            onClick={() =>
                              void runAction('web-revoke-all-sessions', async () => {
                                const res = await bridge?.revokeAllMeshWebSessions?.();
                                if (res?.snapshot) setSnap(res.snapshot);
                              })
                            }
                          >
                            {t('settings.mesh.webRevokeAllSessionsButton')}
                          </Button>
                        ) : null}
                        {confirmWebReset ? (
                          <>
                            <Button
                              size="mini"
                              variant="secondary"
                              tone="destructive"
                              disabled={busy || !bridge?.resetMeshWebAuth}
                              onClick={() =>
                                void runAction('web-reset-auth', async () => {
                                  const next = await bridge?.resetMeshWebAuth?.({});
                                  if (next) setSnap(next);
                                  setConfirmWebReset(false);
                                  setGeneratedEnrollUrl(null);
                                  setNotice(t('settings.mesh.webSavedNotice'));
                                })
                              }
                            >
                              {t('settings.mesh.webResetConfirmButton')}
                            </Button>
                            <Button
                              size="mini"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => setConfirmWebReset(false)}
                            >
                              {t('settings.mesh.webResetCancelButton')}
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="mini"
                            variant="ghost"
                            tone="destructive"
                            disabled={busy || !bridge?.resetMeshWebAuth}
                            onClick={() => setConfirmWebReset(true)}
                          >
                            {t('settings.mesh.webResetAuthButton')}
                          </Button>
                        )}
                      </div>
                    </div>

                    {web.activeSessions.length === 0 ? (
                      <p {...stylex.props(styles.panelDesc)}>
                        {t('settings.mesh.webNoSessionsHint')}
                      </p>
                    ) : (
                      web.activeSessions.map((sess) => (
                        <CompactRow
                          key={sess.sessionId}
                          inset={false}
                          label={`${sess.authMethod.toUpperCase()} · ${sess.remoteIp || 'local'}`}
                          helper={sess.userAgent.slice(0, 72)}
                        >
                          <Button
                            size="mini"
                            variant="ghost"
                            tone="destructive"
                            disabled={busy || !bridge?.revokeMeshWebSession}
                            onClick={() =>
                              void runAction(`revoke-sess-${sess.sessionId}`, async () => {
                                const next = await bridge?.revokeMeshWebSession?.(sess.sessionId);
                                if (next) setSnap(next);
                              })
                            }
                          >
                            <X {...stylex.props(styles.icon14)} aria-hidden="true" />
                          </Button>
                        </CompactRow>
                      ))
                    )}
                  </div>
                </div>
              ) : null}

              <p {...stylex.props(styles.footerAttribution)}>
                {t('settings.mesh.webSecurityNote')}
              </p>
            </div>
          ) : null}
        </div>
      </CompactSection>
    );
  };

  const renderJoinForm = (compact: boolean) => {
    const canSubmitJoin =
      Boolean(joinCode.trim()) &&
      (!isTeamInviteInput || (Boolean(joinEmail.trim()) && joinPassword.length >= 8));

    return (
      <div {...stylex.props(styles.formStack)}>
        {!compact ? (
          <div {...stylex.props(styles.panelIntro)}>
            <p {...stylex.props(styles.panelTitle)}>{t('settings.mesh.joinTitle')}</p>
            <p {...stylex.props(styles.panelDesc)}>{t('settings.mesh.joinHint')}</p>
          </div>
        ) : null}

        <div {...stylex.props(styles.fieldGroup)}>
          <div {...stylex.props(styles.fieldHeader)}>
            <label {...stylex.props(styles.fieldLabel)}>
              {t('settings.mesh.joinCodeLabel')}
            </label>
            {joinKind && joinKind !== 'unknown' ? (
              <span {...stylex.props(styles.modeBadge, styles.modeBadgeAccent)}>
                {joinKind === 'pair'
                  ? t('settings.mesh.detectedPairUri')
                  : joinKind === 'invite'
                    ? t('settings.mesh.detectedTeamInvite')
                    : t('settings.mesh.detectedLanShortCode')}
              </span>
            ) : null}
          </div>
          <Input
            size="small"
            xstyle={styles.inputFull}
            placeholder="lodynest://pair/v1?… · lodynest://invite/v1?… · K7M9-P4X2"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value)}
          />
        </div>

        {isTeamInviteInput ? (
          <div {...stylex.props(styles.formGrid2)}>
            <div {...stylex.props(styles.fieldGroup)}>
              <label {...stylex.props(styles.fieldLabel)}>
                {t('settings.mesh.memberEmailLabel')}
              </label>
              <Input
                size="small"
                xstyle={styles.inputFull}
                placeholder={t('login.emailPlaceholder')}
                value={joinEmail}
                onChange={(e) => setJoinEmail(e.target.value)}
              />
            </div>
            <div {...stylex.props(styles.fieldGroup)}>
              <label {...stylex.props(styles.fieldLabel)}>
                {t('settings.mesh.memberPasswordLabel')}
              </label>
              <Input
                size="small"
                type="password"
                xstyle={styles.inputFull}
                placeholder={t('login.passwordPlaceholder')}
                value={joinPassword}
                onChange={(e) => setJoinPassword(e.target.value)}
              />
            </div>
          </div>
        ) : null}

        <div {...stylex.props(styles.fieldGroup)}>
          <label {...stylex.props(styles.fieldLabel)}>
            {t('settings.mesh.deviceRoleLabel')}
          </label>
          <div {...stylex.props(styles.segmentedTrack2)}>
            <button
              type="button"
              onClick={() => setJoinRole('personal')}
              {...stylex.props(
                styles.segmentedItem,
                joinRole === 'personal' && styles.segmentedItemActive
              )}
            >
              <Laptop {...stylex.props(styles.icon14)} aria-hidden="true" />
              {t('settings.mesh.rolePersonal')}
            </button>
            <button
              type="button"
              onClick={() => setJoinRole('headless-host')}
              {...stylex.props(
                styles.segmentedItem,
                joinRole === 'headless-host' && styles.segmentedItemActive
              )}
            >
              <Server {...stylex.props(styles.icon14)} aria-hidden="true" />
              {t('settings.mesh.roleHeadlessHost')}
            </button>
          </div>
        </div>

        <div {...stylex.props(styles.cardFooterEnd)}>
          <Button
            size="small"
            variant="primary"
            disabled={busy || !canSubmitJoin || !bridge?.joinMeshWithCode}
            onClick={() =>
              void runAction('join', async () => {
                const res = await bridge?.joinMeshWithCode?.({
                  code: joinCode.trim(),
                  deviceClass: joinRole,
                  ...(isTeamInviteInput
                    ? { email: joinEmail.trim(), password: joinPassword }
                    : {}),
                });
                const statusText =
                  res && typeof res['status'] === 'string' ? res['status'] : 'ok';
                const fp =
                  res && typeof res['fingerprint'] === 'string'
                    ? ` (${res['fingerprint']})`
                    : '';
                if (statusText === 'awaiting_owner_approval') {
                  setNotice(`${t('settings.mesh.joinPendingApprovalNotice')}${fp}`);
                } else {
                  setNotice(`${t('settings.mesh.joinSubmittedNotice')}${fp}`);
                }
                setJoinCode('');
                const next = await bridge?.getMeshState?.();
                if (next) setSnap(next);
              })
            }
          >
            {busyAction === 'join' ? (
              <Spinner size="small" />
            ) : (
              <Network {...stylex.props(styles.icon14)} aria-hidden="true" />
            )}
            {t('settings.mesh.joinButton')}
          </Button>
        </div>
      </div>
    );
  };

  if (!bridge?.getMeshState) {
    return (
      <div {...stylex.props(styles.stack)}>
        <section {...stylex.props(styles.heroCard)}>
          <div {...stylex.props(styles.panelIntro)}>
            <p {...stylex.props(styles.panelTitle)}>{t('settings.tabs.meshNetwork')}</p>
            <p {...stylex.props(styles.panelDesc)}>{t('settings.mesh.desktopOnly')}</p>
          </div>
        </section>
        <p {...stylex.props(styles.footerAttribution)}>
          {t('settings.mesh.footerAttribution')}
        </p>
      </div>
    );
  }

  return (
    <div {...stylex.props(styles.stack)}>
      {/* Inline Error / Notice Banners */}
      {effectiveError ? (
        <div {...stylex.props(styles.alertBanner, styles.alertError)} role="alert">
          <div {...stylex.props(styles.alertLeft)}>
            <AlertCircle {...stylex.props(styles.icon16)} aria-hidden="true" />
            <span>{effectiveError}</span>
          </div>
          <Button
            size="mini"
            variant="ghost"
            icon
            onClick={() => {
              if (error) setError(null);
              else if (snap?.lastError) setDismissedSnapError(snap.lastError);
            }}
            aria-label={t('common.close')}
          >
            <X {...stylex.props(styles.icon14)} />
          </Button>
        </div>
      ) : null}

        {notice ? (
          <div {...stylex.props(styles.alertBanner, styles.alertSuccess)} role="status">
            <div {...stylex.props(styles.alertLeft)}>
              <ShieldCheck {...stylex.props(styles.icon16)} aria-hidden="true" />
              <span>{notice}</span>
            </div>
            <Button
              size="mini"
              variant="ghost"
              icon
              onClick={() => setNotice(null)}
              aria-label={t('common.close')}
            >
              <X {...stylex.props(styles.icon14)} />
            </Button>
          </div>
        ) : null}

        {/* ============================================================ */}
        {/* STATE A: NOT INITIALIZED — Clean 3-Mode Guided Setup Card    */}
        {/* ============================================================ */}
        {!snap?.initialized ? (
          <>
          <section {...stylex.props(styles.heroCard)}>
            <div {...stylex.props(styles.segmentedTrack3)} role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={setupTab === 'personal'}
                onClick={() => setSetupTab('personal')}
                {...stylex.props(
                  styles.segmentedItem,
                  setupTab === 'personal' && styles.segmentedItemActive
                )}
              >
                <Network {...stylex.props(styles.icon14)} aria-hidden="true" />
                {t('settings.mesh.modePersonalTab')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={setupTab === 'team'}
                onClick={() => setSetupTab('team')}
                {...stylex.props(
                  styles.segmentedItem,
                  setupTab === 'team' && styles.segmentedItemActive
                )}
              >
                <Users {...stylex.props(styles.icon14)} aria-hidden="true" />
                {t('settings.mesh.modeTeamTab')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={setupTab === 'join'}
                onClick={() => setSetupTab('join')}
                {...stylex.props(
                  styles.segmentedItem,
                  setupTab === 'join' && styles.segmentedItemActive
                )}
              >
                <KeyRound {...stylex.props(styles.icon14)} aria-hidden="true" />
                {t('settings.mesh.modeJoinTab')}
              </button>
            </div>

            {setupTab === 'personal' ? (
              <div {...stylex.props(styles.formStack)}>
                <div {...stylex.props(styles.panelIntro)}>
                  <p {...stylex.props(styles.panelTitle)}>
                    {t('settings.mesh.personalSetupTitle')}
                  </p>
                  <p {...stylex.props(styles.panelDesc)}>
                    {t('settings.mesh.notInitializedHint')}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setShowPersonalAdvanced((v) => !v)}
                  {...stylex.props(styles.disclosureBtn)}
                >
                  {showPersonalAdvanced ? (
                    <ChevronDown {...stylex.props(styles.icon14)} />
                  ) : (
                    <ChevronRight {...stylex.props(styles.icon14)} />
                  )}
                  {t('settings.mesh.advancedOptionsToggle')} · {portInput || '8787'}
                </button>

                {showPersonalAdvanced ? (
                  <div {...stylex.props(styles.formGrid2, styles.disclosurePanel)}>
                    <div {...stylex.props(styles.fieldGroup)}>
                      <label {...stylex.props(styles.fieldLabel)}>
                        {t('settings.mesh.deviceNameLabel')}
                      </label>
                      <Input
                        size="small"
                        xstyle={styles.inputFull}
                        placeholder={snap?.deviceName || 'MacBook'}
                        value={personalDeviceName}
                        onChange={(e) => setPersonalDeviceName(e.target.value)}
                      />
                    </div>
                    <div {...stylex.props(styles.fieldGroup)}>
                      <label {...stylex.props(styles.fieldLabel)}>
                        {t('settings.mesh.portLabel')}
                      </label>
                      <Input
                        size="small"
                        xstyle={styles.inputFull}
                        placeholder="8787"
                        value={portInput}
                        onChange={(e) => setPortInput(e.target.value)}
                      />
                    </div>
                  </div>
                ) : null}

                <div {...stylex.props(styles.cardFooter)}>
                  <span {...stylex.props(styles.panelDesc)}>
                    {t('settings.mesh.personalSetupFootnote')}
                  </span>
                  <Button
                    size="small"
                    variant="primary"
                    disabled={busy || !parsedPort || !bridge?.createMeshNetwork}
                    onClick={() =>
                      void runAction('create-personal', async () => {
                        const next = await bridge?.createMeshNetwork?.({
                          mode: 'personal',
                          port: parsedPort ?? 8787,
                          deviceName: personalDeviceName.trim() || undefined,
                          ...(addressFormInitialized && !addressValidationError
                            ? {
                                connectionAddresses: {
                                  allowLan,
                                  lanAddress: lanAddressInput.trim(),
                                  allowTailscale,
                                  tailscaleAddress: allowTailscale
                                    ? tailscaleAddressInput.trim()
                                    : '',
                                  allowPublic,
                                  publicAddress: allowPublic ? publicAddressInput.trim() : '',
                                },
                              }
                            : {}),
                        });
                        if (next) {
                          setSnap(next);
                          syncAddressFormFromSnapshot(next);
                        }
                      })
                    }
                  >
                    {busyAction === 'create-personal' ? (
                      <Spinner size="small" />
                    ) : (
                      <Play {...stylex.props(styles.icon14)} aria-hidden="true" />
                    )}
                    {t('settings.mesh.startPersonalButton')}
                  </Button>
                </div>
              </div>
            ) : null}

            {setupTab === 'team' ? (
              <div {...stylex.props(styles.formStack)}>
                <div {...stylex.props(styles.panelIntro)}>
                  <p {...stylex.props(styles.panelTitle)}>
                    {t('settings.mesh.createTeamTitle')}
                  </p>
                  <p {...stylex.props(styles.panelDesc)}>
                    {t('settings.mesh.createTeamHint')}
                  </p>
                </div>

                <div {...stylex.props(styles.formGrid2)}>
                  <div {...stylex.props(styles.fieldGroup)}>
                    <label {...stylex.props(styles.fieldLabel)}>
                      {t('settings.mesh.networkNameLabel')}
                    </label>
                    <Input
                      size="small"
                      xstyle={styles.inputFull}
                      placeholder={t('settings.mesh.networkNamePlaceholder')}
                      value={networkName}
                      onChange={(e) => setNetworkName(e.target.value)}
                    />
                  </div>
                  <div {...stylex.props(styles.fieldGroup)}>
                    <label {...stylex.props(styles.fieldLabel)}>
                      {t('settings.mesh.portLabel')}
                    </label>
                    <Input
                      size="small"
                      xstyle={styles.inputFull}
                      placeholder="8787"
                      value={portInput}
                      onChange={(e) => setPortInput(e.target.value)}
                    />
                  </div>
                  <div {...stylex.props(styles.fieldGroup)}>
                    <label {...stylex.props(styles.fieldLabel)}>
                      {t('settings.mesh.adminEmailLabel')}
                    </label>
                    <Input
                      size="small"
                      xstyle={styles.inputFull}
                      placeholder={t('login.emailPlaceholder')}
                      value={teamEmail}
                      onChange={(e) => setTeamEmail(e.target.value)}
                    />
                  </div>
                  <div {...stylex.props(styles.fieldGroup)}>
                    <label {...stylex.props(styles.fieldLabel)}>
                      {t('settings.mesh.adminPasswordLabel')}
                    </label>
                    <Input
                      size="small"
                      type="password"
                      xstyle={styles.inputFull}
                      placeholder={t('login.passwordPlaceholder')}
                      value={teamPassword}
                      onChange={(e) => setTeamPassword(e.target.value)}
                    />
                  </div>
                </div>

                <div {...stylex.props(styles.cardFooter)}>
                  <span {...stylex.props(styles.panelDesc)}>
                    {t('settings.mesh.teamSetupFootnote')}
                  </span>
                  <Button
                    size="small"
                    variant="primary"
                    disabled={
                      busy ||
                      !parsedPort ||
                      !teamEmail.trim() ||
                      teamPassword.length < 8 ||
                      !bridge?.createMeshNetwork
                    }
                    onClick={() =>
                      void runAction('create-team', async () => {
                        const next = await bridge?.createMeshNetwork?.({
                          mode: 'team',
                          port: parsedPort ?? 8787,
                          networkName: networkName.trim() || undefined,
                          ownerEmail: teamEmail.trim(),
                          ownerPassword: teamPassword,
                          ...(addressFormInitialized && !addressValidationError
                            ? {
                                connectionAddresses: {
                                  allowLan,
                                  lanAddress: lanAddressInput.trim(),
                                  allowTailscale,
                                  tailscaleAddress: allowTailscale
                                    ? tailscaleAddressInput.trim()
                                    : '',
                                  allowPublic,
                                  publicAddress: allowPublic ? publicAddressInput.trim() : '',
                                },
                              }
                            : {}),
                        });
                        if (next) {
                          setSnap(next);
                          syncAddressFormFromSnapshot(next);
                        }
                        setTeamPassword('');
                      })
                    }
                  >
                    {busyAction === 'create-team' ? (
                      <Spinner size="small" />
                    ) : (
                      <Users {...stylex.props(styles.icon14)} aria-hidden="true" />
                    )}
                    {t('settings.mesh.createTeamButton')}
                  </Button>
                </div>
              </div>
            ) : null}

            {setupTab === 'join' ? renderJoinForm(false) : null}
          </section>

          {setupTab !== 'join' ? renderConnectionAddressesSection() : null}
        </>
        ) : (
          /* ============================================================ */
          /* STATE B: INITIALIZED — Crisp Hero Status + Boxed Sections    */
          /* ============================================================ */
          <>
            {/* 1. Node Status Hero Card */}
            <section {...stylex.props(styles.heroCard)}>
              <div {...stylex.props(styles.statusHeader)}>
                <div {...stylex.props(styles.statusIdentity)}>
                  <div {...stylex.props(styles.nodeIconFrame)}>
                    {snap.networkMode === 'team' ? (
                      <Users {...stylex.props(styles.icon16)} aria-hidden="true" />
                    ) : (
                      <Network {...stylex.props(styles.icon16)} aria-hidden="true" />
                    )}
                  </div>
                  <div {...stylex.props(styles.nodeTitleBlock)}>
                    <div {...stylex.props(styles.nodeTitleRow)}>
                      <p {...stylex.props(styles.nodeTitle)}>
                        {snap.networkName || 'LodyNest Mesh'}
                      </p>
                      <span
                        {...stylex.props(
                          styles.modeBadge,
                          snap.networkMode === 'team'
                            ? styles.modeBadgeAccent
                            : styles.modeBadgeActive
                        )}
                      >
                        {snap.networkMode === 'team'
                          ? t('settings.mesh.modeTeamBadge')
                          : t('settings.mesh.modePersonalBadge')}
                      </span>
                    </div>
                    <span {...stylex.props(styles.statusLine)}>
                      <span
                        {...stylex.props(
                          styles.statusDot,
                          snap.running ? styles.dotRunning : styles.dotStopped
                        )}
                      />
                      {snap.running
                        ? t('settings.mesh.runningLabel')
                        : t('settings.mesh.stoppedLabel')}
                      {' · '}
                      {snap.deviceName}
                    </span>
                  </div>
                </div>

                <div {...stylex.props(styles.inlineRow)}>
                  {snap.running ? (
                    <>
                      <Button
                        size="small"
                        variant="secondary"
                        icon
                        disabled={busy}
                        aria-label={t('settings.mesh.refreshButton')}
                        onClick={() =>
                          void runAction('refresh', async () => {
                            await bridge?.refreshMeshWorkspaces?.();
                            const next = await bridge?.getMeshState?.();
                            if (next) setSnap(next);
                          })
                        }
                      >
                        {busyAction === 'refresh' ? (
                          <Spinner size="small" />
                        ) : (
                          <RefreshCw {...stylex.props(styles.icon14)} />
                        )}
                      </Button>
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void runAction('stop', async () => {
                            const next = await bridge?.stopMesh?.();
                            if (next) setSnap(next);
                          })
                        }
                      >
                        {busyAction === 'stop' ? (
                          <Spinner size="small" />
                        ) : (
                          <Square {...stylex.props(styles.icon14)} aria-hidden="true" />
                        )}
                        {t('settings.mesh.stopButton')}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="small"
                      variant="primary"
                      disabled={busy || !bridge?.startMesh}
                      onClick={() =>
                        void runAction('start', async () => {
                          const next = await bridge?.startMesh?.();
                          if (next) setSnap(next);
                        })
                      }
                    >
                      {busyAction === 'start' ? (
                        <Spinner size="small" />
                      ) : (
                        <Play {...stylex.props(styles.icon14)} aria-hidden="true" />
                      )}
                      {t('settings.mesh.startButton')}
                    </Button>
                  )}
                </div>
              </div>

              {/* 4-column Key Metrics Strip */}
              <div {...stylex.props(styles.metricsGrid)}>
                <div {...stylex.props(styles.metricTile)}>
                  <span {...stylex.props(styles.metricLabel)}>
                    {t('settings.mesh.metricPort')}
                  </span>
                  <span {...stylex.props(styles.metricValue)}>
                    :{snap.listenPort ?? snap.preferences.port}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!snap.deviceFingerprint}
                  onClick={() =>
                    snap.deviceFingerprint
                      ? void copyValue('fp', snap.deviceFingerprint)
                      : undefined
                  }
                  {...stylex.props(styles.metricTile, styles.metricTileClickable)}
                >
                  <span {...stylex.props(styles.metricLabel)}>
                    {copiedKey === 'fp'
                      ? t('settings.mesh.copiedLabel')
                      : t('settings.mesh.metricFingerprint')}
                  </span>
                  <span {...stylex.props(styles.metricValue)}>
                    {snap.deviceFingerprint ?? '—'}
                  </span>
                </button>
                <div {...stylex.props(styles.metricTile)}>
                  <span {...stylex.props(styles.metricLabel)}>
                    {t('settings.mesh.metricDevices')}
                  </span>
                  <span {...stylex.props(styles.metricValue)}>{activeDevicesCount}</span>
                </div>
                <div {...stylex.props(styles.metricTile)}>
                  <span {...stylex.props(styles.metricLabel)}>
                    {t('settings.mesh.metricLedger')}
                  </span>
                  <span {...stylex.props(styles.metricValue)}>
                    T{snap.controlTerm} · #{Math.max(0, snap.latestSeq)}
                  </span>
                </div>
              </div>

              {/* Collapsible Personal -> Team In-Place Upgrade */}
              {snap.networkMode === 'personal' ? (
                <div {...stylex.props(styles.disclosurePanel)}>
                  <button
                    type="button"
                    onClick={() => setShowUpgradeForm((v) => !v)}
                    {...stylex.props(styles.disclosureBtn)}
                  >
                    {showUpgradeForm ? (
                      <ChevronDown {...stylex.props(styles.icon14)} />
                    ) : (
                      <ChevronRight {...stylex.props(styles.icon14)} />
                    )}
                    {t('settings.mesh.upgradeTeamTitle')}
                  </button>

                  {showUpgradeForm ? (
                    <div
                      {...stylex.props(styles.formStack)}
                      style={{ marginTop: '12px' }}
                    >
                      <p {...stylex.props(styles.panelDesc)}>
                        {t('settings.mesh.upgradeTeamHint')}
                      </p>
                      <div {...stylex.props(styles.formGrid2)}>
                        <div {...stylex.props(styles.fieldGroup)}>
                          <label {...stylex.props(styles.fieldLabel)}>
                            {t('settings.mesh.adminEmailLabel')}
                          </label>
                          <Input
                            size="small"
                            xstyle={styles.inputFull}
                            placeholder={t('login.emailPlaceholder')}
                            value={teamEmail}
                            onChange={(e) => setTeamEmail(e.target.value)}
                          />
                        </div>
                        <div {...stylex.props(styles.fieldGroup)}>
                          <label {...stylex.props(styles.fieldLabel)}>
                            {t('settings.mesh.adminPasswordLabel')}
                          </label>
                          <Input
                            size="small"
                            type="password"
                            xstyle={styles.inputFull}
                            placeholder={t('login.passwordPlaceholder')}
                            value={teamPassword}
                            onChange={(e) => setTeamPassword(e.target.value)}
                          />
                        </div>
                      </div>
                      <div {...stylex.props(styles.cardFooterEnd)}>
                        <Button
                          size="small"
                          variant="primary"
                          disabled={
                            busy ||
                            !snap.running ||
                            !teamEmail.trim() ||
                            teamPassword.length < 8
                          }
                          onClick={() =>
                            void runAction('upgrade-team', async () => {
                              const next = await bridge?.upgradeMeshToTeam?.({
                                ownerEmail: teamEmail.trim(),
                                ownerPassword: teamPassword,
                              });
                              if (next) setSnap(next);
                              setTeamPassword('');
                              setShowUpgradeForm(false);
                            })
                          }
                        >
                          {busyAction === 'upgrade-team' ? (
                            <Spinner size="small" />
                          ) : (
                            <Users {...stylex.props(styles.icon14)} aria-hidden="true" />
                          )}
                          {t('settings.mesh.upgradeTeamButton')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>

            {/* 2. Connection Addresses & Access Scope */}
            {renderConnectionAddressesSection()}

            {/* 2.5. LodyNest Web Access (HTTPS + Password / Passkey, Default-Closed) */}
            {renderWebAccessSection()}

            {/* 3. Quick Device Pairing & Join */}
            <CompactSection title={t('settings.mesh.pairingSection')} boxed>
              <CompactRow
                label={t('settings.mesh.generatePairTitle')}
                helper={t('settings.mesh.generatePairHint')}
              >
                <Button
                  size="small"
                  variant="primary"
                  disabled={busy || !snap.running || !bridge?.startMeshPairing}
                  onClick={() =>
                    void runAction('pair', async () => {
                      await bridge?.startMeshPairing?.({ withLanShortCode: true });
                      const next = await bridge?.getMeshState?.();
                      if (next) setSnap(next);
                    })
                  }
                >
                  {busyAction === 'pair' ? (
                    <Spinner size="small" />
                  ) : (
                    <KeyRound {...stylex.props(styles.icon14)} aria-hidden="true" />
                  )}
                  {t('settings.mesh.generatePairButton')}
                </Button>
              </CompactRow>

              {snap.activePairing ? (
                <div {...stylex.props(styles.sectionBlock)}>
                  <div {...stylex.props(styles.pairingBox)}>
                    <div {...stylex.props(styles.fieldHeader)}>
                      <span {...stylex.props(styles.fieldLabel)}>
                        {t('settings.mesh.activePairTitle')}
                      </span>
                      <span {...stylex.props(styles.modeBadge, styles.modeBadgeActive)}>
                        {t('settings.mesh.pairWaitingBadge')}
                      </span>
                    </div>

                    {snap.activePairing.lanShortCode ? (
                      <div {...stylex.props(styles.shortCodeBanner)}>
                        <div {...stylex.props(styles.fieldGroup)}>
                          <span {...stylex.props(styles.metricLabel)}>
                            {t('settings.mesh.lanShortCodeLabel')}
                          </span>
                          <span {...stylex.props(styles.shortCodeText)}>
                            {snap.activePairing.lanShortCode}
                          </span>
                        </div>
                        <Button
                          size="small"
                          variant="secondary"
                          onClick={() =>
                            void copyValue('lan', snap.activePairing!.lanShortCode!)
                          }
                        >
                          {copiedKey === 'lan' ? (
                            <Check {...stylex.props(styles.icon14)} />
                          ) : (
                            <Copy {...stylex.props(styles.icon14)} />
                          )}
                          {copiedKey === 'lan'
                            ? t('settings.mesh.copiedLabel')
                            : t('settings.mesh.copyShortCode')}
                        </Button>
                      </div>
                    ) : null}

                    <div {...stylex.props(styles.fieldGroup)}>
                      <span {...stylex.props(styles.fieldLabel)}>
                        {t('settings.mesh.pairUriLabel')}
                      </span>
                      <div {...stylex.props(styles.monoBoxRow)}>
                        <span {...stylex.props(styles.monoBoxText)}>
                          {snap.activePairing.pairUri}
                        </span>
                        <Button
                          size="mini"
                          variant="secondary"
                          onClick={() =>
                            void copyValue('pair', snap.activePairing!.pairUri)
                          }
                        >
                          {copiedKey === 'pair' ? (
                            <Check {...stylex.props(styles.icon14)} />
                          ) : (
                            <Copy {...stylex.props(styles.icon14)} />
                          )}
                          {copiedKey === 'pair'
                            ? t('settings.mesh.copiedLabel')
                            : t('settings.mesh.copyPairUri')}
                        </Button>
                      </div>
                    </div>

                    <div {...stylex.props(styles.cardFooterEnd)}>
                      <Button
                        size="small"
                        variant="primary"
                        disabled={busy}
                        onClick={() =>
                          void runAction('approve', async () => {
                            const approved = await bridge?.approveMeshPairing?.();
                            if (approved) {
                              setNotice(
                                `${t('settings.mesh.pairApprovedNotice')}: ${approved.deviceName}`
                              );
                            }
                            const next = await bridge?.getMeshState?.();
                            if (next) setSnap(next);
                          })
                        }
                      >
                        {busyAction === 'approve' ? (
                          <Spinner size="small" />
                        ) : (
                          <Check {...stylex.props(styles.icon14)} aria-hidden="true" />
                        )}
                        {t('settings.mesh.approvePairButton')}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}

              <div {...stylex.props(styles.sectionBlock)}>
                <button
                  type="button"
                  onClick={() => setShowJoinInRunning((v) => !v)}
                  {...stylex.props(styles.disclosureBtn)}
                >
                  {showJoinInRunning ? (
                    <ChevronDown {...stylex.props(styles.icon14)} />
                  ) : (
                    <ChevronRight {...stylex.props(styles.icon14)} />
                  )}
                  {t('settings.mesh.joinTitle')}
                </button>
                {showJoinInRunning ? renderJoinForm(true) : null}
              </div>
            </CompactSection>

            {/* 3. Paired Devices & Local Blocklist */}
            <CompactSection
              title={t('settings.mesh.devicesSection')}
              headerRight={
                <span {...stylex.props(styles.modeBadge)}>{snap.devices.length}</span>
              }
              boxed
            >
              {snap.devices.length === 0 ? (
                <SettingsEmptyList>{t('settings.mesh.noDevicesHint')}</SettingsEmptyList>
              ) : (
                snap.devices.map((dev) => {
                  const isSelf = dev.deviceId === snap.deviceId;
                  const roleText =
                    dev.deviceClass === 'headless-host'
                      ? t('settings.mesh.roleHeadlessHost')
                      : t('settings.mesh.rolePersonal');
                  const statusText = dev.locallyBlocked
                    ? t('settings.mesh.statusBlocked')
                    : dev.active
                      ? t('settings.mesh.statusActive')
                      : t('settings.mesh.statusRevoked');
                  return (
                    <CompactRow
                      key={dev.deviceId}
                      leading={
                        <span {...stylex.props(styles.deviceIconBadge)}>
                          {dev.deviceClass === 'headless-host' ? (
                            <Server {...stylex.props(styles.icon14)} aria-hidden="true" />
                          ) : (
                            <Laptop {...stylex.props(styles.icon14)} aria-hidden="true" />
                          )}
                        </span>
                      }
                      label={
                        isSelf
                          ? `${dev.deviceName} (${t('settings.mesh.thisDeviceTag')})`
                          : dev.deviceName
                      }
                      helper={`${dev.fingerprint} · ${roleText} · ${statusText}`}
                    >
                      {isSelf ? (
                        <span {...stylex.props(styles.modeBadge, styles.modeBadgeActive)}>
                          {t('settings.mesh.thisDeviceTag')}
                        </span>
                      ) : (
                        <Button
                          size="mini"
                          variant={dev.locallyBlocked ? 'secondary' : 'ghost'}
                          tone={dev.locallyBlocked ? 'neutral' : 'destructive'}
                          disabled={busy}
                          onClick={() =>
                            void runAction(`block-${dev.deviceId}`, async () => {
                              const next = dev.locallyBlocked
                                ? await bridge?.unblockMeshPeer?.(dev.deviceId)
                                : await bridge?.blockMeshPeer?.(dev.deviceId);
                              if (next) setSnap(next);
                            })
                          }
                        >
                          <ShieldBan {...stylex.props(styles.icon14)} aria-hidden="true" />
                          {dev.locallyBlocked
                            ? t('settings.mesh.unblockPeerButton')
                            : t('settings.mesh.blockPeerButton')}
                        </Button>
                      )}
                    </CompactRow>
                  );
                })
              )}
            </CompactSection>

            {/* 4. Team Accounts, Invites & Owner-Signed Grants */}
            {snap.networkMode === 'team' ? (
              <CompactSection
                title={t('settings.mesh.teamSection')}
                headerRight={
                  <span {...stylex.props(styles.modeBadge, styles.modeBadgeAccent)}>
                    {snap.members.filter((m) => m.active).length}{' '}
                    {t('settings.mesh.membersUnit')}
                  </span>
                }
                boxed
              >
                {/* Team Invite Generator */}
                <div {...stylex.props(styles.sectionBlock)}>
                  <div {...stylex.props(styles.panelIntro)}>
                    <p {...stylex.props(styles.panelTitle)}>
                      {t('settings.mesh.createTeamInviteTitle')}
                    </p>
                    <p {...stylex.props(styles.panelDesc)}>
                      {t('settings.mesh.createTeamInviteHint')}
                    </p>
                  </div>
                  <div {...stylex.props(styles.inlineInputRow)}>
                    <div {...stylex.props(styles.flexGrow)}>
                      <Input
                        size="small"
                        xstyle={styles.inputFull}
                        placeholder={t('settings.mesh.inviteEmailPlaceholder')}
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                      />
                    </div>
                    <Button
                      size="small"
                      variant="primary"
                      disabled={busy || !snap.running}
                      onClick={() =>
                        void runAction('invite', async () => {
                          const inv = await bridge?.createMeshTeamInvite?.({
                            role: 'member',
                            maxUses: 1,
                            targetEmail: inviteEmail.trim() || undefined,
                          });
                          if (inv) setGeneratedInviteUri(inv.inviteUri);
                          setInviteEmail('');
                        })
                      }
                    >
                      {busyAction === 'invite' ? (
                        <Spinner size="small" />
                      ) : (
                        <UserPlus {...stylex.props(styles.icon14)} aria-hidden="true" />
                      )}
                      {t('settings.mesh.createInviteButton')}
                    </Button>
                  </div>

                  {generatedInviteUri ? (
                    <div {...stylex.props(styles.monoBoxRow)}>
                      <span {...stylex.props(styles.monoBoxText)}>{generatedInviteUri}</span>
                      <Button
                        size="mini"
                        variant="secondary"
                        onClick={() => void copyValue('invite', generatedInviteUri)}
                      >
                        {copiedKey === 'invite' ? (
                          <Check {...stylex.props(styles.icon14)} />
                        ) : (
                          <Copy {...stylex.props(styles.icon14)} />
                        )}
                        {copiedKey === 'invite'
                          ? t('settings.mesh.copiedLabel')
                          : t('settings.mesh.copyInviteUri')}
                      </Button>
                    </div>
                  ) : null}
                </div>

                {/* Team Members Directory */}
                {snap.members.map((member) => {
                  const memberRoleLabel =
                    member.role === 'owner'
                      ? t('settings.mesh.memberRoleOwner')
                      : member.role === 'admin'
                        ? t('settings.mesh.memberRoleAdmin')
                        : t('settings.mesh.memberRoleMember');
                  return (
                    <CompactRow
                      key={member.accountId}
                      label={member.displayName}
                      helper={`${memberRoleLabel} · ${member.accountId}`}
                    >
                      <div {...stylex.props(styles.inlineRow)}>
                        <Button
                          size="mini"
                          variant="ghost"
                          onClick={() => void copyValue(`acc-${member.accountId}`, member.accountId)}
                        >
                          {copiedKey === `acc-${member.accountId}` ? (
                            <Check {...stylex.props(styles.icon14)} />
                          ) : (
                            <Copy {...stylex.props(styles.icon14)} />
                          )}
                        </Button>
                        {member.accountId !== snap.accountId ? (
                          <Button
                            size="mini"
                            variant="secondary"
                            onClick={() => {
                              setGrantTargetAccount(member.accountId);
                              setShowGrantBuilder(true);
                            }}
                          >
                            <Plus {...stylex.props(styles.icon14)} aria-hidden="true" />
                            {t('settings.mesh.shareWithMemberButton')}
                          </Button>
                        ) : null}
                      </div>
                    </CompactRow>
                  );
                })}

                {/* Collapsible Owner-Signed Grant Builder */}
                <div {...stylex.props(styles.sectionBlock)}>
                  <button
                    type="button"
                    onClick={() => setShowGrantBuilder((v) => !v)}
                    {...stylex.props(styles.disclosureBtn)}
                  >
                    {showGrantBuilder ? (
                      <ChevronDown {...stylex.props(styles.icon14)} />
                    ) : (
                      <ChevronRight {...stylex.props(styles.icon14)} />
                    )}
                    {t('settings.mesh.grantTitle')}
                  </button>

                  {showGrantBuilder ? (
                    <div {...stylex.props(styles.formStack)}>
                      <p {...stylex.props(styles.panelDesc)}>
                        {t('settings.mesh.grantHint')}
                      </p>

                      {otherTeamMembers.length > 0 ? (
                        <div {...stylex.props(styles.memberChips)}>
                          {otherTeamMembers.map((m) => (
                            <button
                              key={m.accountId}
                              type="button"
                              onClick={() => setGrantTargetAccount(m.accountId)}
                              {...stylex.props(
                                styles.chipButton,
                                grantTargetAccount === m.accountId &&
                                  styles.chipButtonSelected
                              )}
                            >
                              {m.displayName}
                            </button>
                          ))}
                        </div>
                      ) : null}

                      <div {...stylex.props(styles.fieldGroup)}>
                        <label {...stylex.props(styles.fieldLabel)}>
                          {t('settings.mesh.grantAccountLabel')}
                        </label>
                        <Input
                          size="small"
                          xstyle={styles.inputFull}
                          placeholder={t('settings.mesh.grantAccountPlaceholder')}
                          value={grantTargetAccount}
                          onChange={(e) => setGrantTargetAccount(e.target.value)}
                        />
                      </div>

                      <div {...stylex.props(styles.formGrid2)}>
                        <div {...stylex.props(styles.fieldGroup)}>
                          <label {...stylex.props(styles.fieldLabel)}>
                            {t('settings.mesh.grantWorkspaceLabel')}
                          </label>
                          <Input
                            size="small"
                            xstyle={styles.inputFull}
                            placeholder={t('settings.mesh.grantWorkspacePlaceholder')}
                            value={grantWorkspaceId}
                            onChange={(e) => setGrantWorkspaceId(e.target.value)}
                          />
                        </div>
                        <div {...stylex.props(styles.fieldGroup)}>
                          <label {...stylex.props(styles.fieldLabel)}>
                            {t('settings.mesh.grantSessionLabel')}
                          </label>
                          <Input
                            size="small"
                            xstyle={styles.inputFull}
                            placeholder={t('settings.mesh.grantSessionPlaceholder')}
                            value={grantSessionId}
                            onChange={(e) => setGrantSessionId(e.target.value)}
                          />
                        </div>
                      </div>

                      <div {...stylex.props(styles.switchList)}>
                        <CompactRow
                          inset={false}
                          label={t('settings.mesh.grantRelayOnlyLabel')}
                        >
                          <Switch
                            checked={grantRelayOnly}
                            onCheckedChange={setGrantRelayOnly}
                          />
                        </CompactRow>
                        {!grantSessionId.trim() ? (
                          <CompactRow
                            inset={false}
                            label={t('settings.mesh.grantFutureLabel')}
                          >
                            <Switch
                              checked={grantIncludeFuture}
                              onCheckedChange={setGrantIncludeFuture}
                            />
                          </CompactRow>
                        ) : null}
                        <CompactRow
                          inset={false}
                          label={t('settings.mesh.grantExecuteLabel')}
                        >
                          <Switch
                            checked={grantAllowExecute}
                            onCheckedChange={setGrantAllowExecute}
                          />
                        </CompactRow>
                      </div>

                      {grantAllowExecute ? (
                        <div {...stylex.props(styles.alertBanner, styles.alertWarning)}>
                          <div {...stylex.props(styles.alertLeft)}>
                            <ShieldAlert
                              {...stylex.props(styles.icon16)}
                              aria-hidden="true"
                            />
                            <span>{t('settings.mesh.executeRiskWarning')}</span>
                          </div>
                        </div>
                      ) : null}

                      <div {...stylex.props(styles.cardFooterEnd)}>
                        <Button
                          size="small"
                          variant="primary"
                          disabled={
                            busy ||
                            !snap.running ||
                            !grantTargetAccount.trim() ||
                            !grantWorkspaceId.trim()
                          }
                          onClick={() =>
                            void runAction('grant', async () => {
                              const scope = grantSessionId.trim()
                                ? ({
                                    kind: 'session',
                                    workspaceId: grantWorkspaceId.trim(),
                                    sessionId: grantSessionId.trim(),
                                  } as const)
                                : ({
                                    kind: 'workspace',
                                    workspaceId: grantWorkspaceId.trim(),
                                    sessionIdsSnapshot: [],
                                    includeFutureSessions: grantIncludeFuture,
                                  } as const);
                              await bridge?.upsertMeshGrant?.({
                                granteeAccountId: grantTargetAccount.trim(),
                                scope,
                                capabilities: {
                                  read: true,
                                  propose: grantAllowExecute,
                                  execute: grantAllowExecute,
                                  executeToolPolicy: 'owner-approve-sensitive',
                                  hostTerminal: false,
                                  hostFiles: false,
                                },
                                transportPolicy: grantRelayOnly
                                  ? 'relay-only'
                                  : 'direct-or-relay',
                              });
                              setNotice(t('settings.mesh.grantIssuedNotice'));
                              setGrantSessionId('');
                              const next = await bridge?.getMeshState?.();
                              if (next) setSnap(next);
                            })
                          }
                        >
                          {busyAction === 'grant' ? (
                            <Spinner size="small" />
                          ) : (
                            <ShieldCheck
                              {...stylex.props(styles.icon14)}
                              aria-hidden="true"
                            />
                          )}
                          {t('settings.mesh.issueGrantButton')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Active Issued Grants */}
                {activeGrants.map((grant) => (
                  <CompactRow
                    key={grant.grantId}
                    label={`${grant.scope.workspaceId}${grant.scope.kind === 'session' ? ` / ${grant.scope.sessionId}` : ''}`}
                    helper={`${grant.granteeAccountId} · ${
                      grant.capabilities.execute
                        ? t('settings.mesh.capExecuteBadge')
                        : t('settings.mesh.capReadBadge')
                    } · ${
                      grant.transportPolicy === 'relay-only'
                        ? t('settings.mesh.transportRelayOnly')
                        : t('settings.mesh.transportDirectOrRelay')
                    }`}
                  >
                    <Button
                      size="mini"
                      variant="ghost"
                      tone="destructive"
                      disabled={busy || !snap.running}
                      onClick={() =>
                        void runAction(`revoke-${grant.grantId}`, async () => {
                          await bridge?.revokeMeshGrant?.(grant.grantId);
                          const next = await bridge?.getMeshState?.();
                          if (next) setSnap(next);
                        })
                      }
                    >
                      <Trash2 {...stylex.props(styles.icon14)} aria-hidden="true" />
                      {t('settings.mesh.revokeGrantButton')}
                    </Button>
                  </CompactRow>
                ))}
              </CompactSection>
            ) : null}
          </>
        )}

        <p {...stylex.props(styles.footerAttribution)}>
          {t('settings.mesh.footerAttribution')}
        </p>
      </div>
  );
}

export function LodyNestMeshSettingsComponent(): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div className={settingContainerClass}>
      <SettingsPageLead>{t('settings.mesh.lead')}</SettingsPageLead>
      <LodyNestMeshSettingsBody />
    </div>
  );
}
