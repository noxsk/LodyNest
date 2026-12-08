import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Fingerprint,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  Network,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Smartphone,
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
import { PasswordInput } from '@lody/ui/password-input';
import { Spinner } from '@lody/ui/spinner';
import { Switch } from '@lody/ui/switch';
import {
  CompactRow,
  CompactSection,
  SettingsEmptyList,
} from '@/components/settings/compact-layout';
import { SettingsPageLead } from '@/components/settings/settings-page-header';
import { settingContainerClass } from '@/components/settings';
import { openExternalUrl } from '@/lib/native-browser';
import {
  getDesktopBridge,
  type DesktopMeshStateSnapshot,
} from './desktop-bridge';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';
import {
  formatCompactFilePath,
  formatWebSessionTimestamp,
  isInvalidPasskeyRpIdInput,
  parseWebSessionUserAgent,
} from './selfhost-mesh-web-format';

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
  webSectionWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[1.5],
  },
  sectionFooterNote: {
    margin: 0,
    paddingInline: space[1],
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    color: colors.tertiaryLabel,
  },
  deviceIconBadgeActive: {
    backgroundColor: `color-mix(in oklab, ${colors.success} 12%, transparent)`,
    borderColor: `color-mix(in oklab, ${colors.success} 28%, transparent)`,
    color: colors.success,
  },
  compactList: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[1.5],
  },
  urlKindTag: {
    minWidth: '58px',
    justifyContent: 'center',
    flexShrink: 0,
  },
  urlActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1],
    flexShrink: 0,
  },
  attachedPanelWrap: {
    paddingInline: space[4],
    paddingBottom: space[3],
    paddingTop: 0,
  },
  subPanel: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[3],
    padding: space[3],
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    backgroundColor: `color-mix(in oklab, transparent, ${colors.label} 3%)`,
  },
  subPanelDivider: {
    paddingTop: space[3],
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.separator,
  },
  subPanelRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[3],
  },
  subPanelRowText: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
    flex: 1,
  },
  subPanelRowTitle: {
    margin: 0,
    fontSize: uiText.subheadlineSize,
    lineHeight: uiText.subheadlineLeading,
    fontWeight: 500,
    color: colors.label,
  },
  subPanelRowTitleDisabled: {
    color: colors.tertiaryLabel,
  },
  sectionSubHeading: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    fontSize: uiText.subheadlineSize,
    lineHeight: uiText.subheadlineLeading,
    fontWeight: 600,
    color: colors.label,
  },
  recordList: {
    display: 'flex',
    flexDirection: 'column',
  },
  recordRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[3],
    paddingBlock: space[2],
    minWidth: 0,
  },
  recordRowRuled: {
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.separator,
  },
  recordIdentity: {
    display: 'flex',
    alignItems: 'center',
    gap: space[3],
    minWidth: 0,
    flex: 1,
  },
  recordText: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
    flex: 1,
  },
  recordTitleRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space[1.5],
    minWidth: 0,
  },
  recordTitle: {
    margin: 0,
    fontSize: uiText.subheadlineSize,
    lineHeight: uiText.subheadlineLeading,
    fontWeight: 500,
    color: colors.label,
  },
  recordSub: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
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

  // LodyNest Web (HTTPS Mesh Native Web) form & progressive-disclosure state
  const [showWebSetup, setShowWebSetup] = useState(false);
  const [webSetupMode, setWebSetupMode] = useState<'password' | 'passkey-only'>('password');
  const [editingWebPassword, setEditingWebPassword] = useState(false);
  const [showPasskeyPanel, setShowPasskeyPanel] = useState(false);
  const [showRestorePasswordForm, setShowRestorePasswordForm] = useState(false);
  const [showCustomTlsForm, setShowCustomTlsForm] = useState(false);
  const [webPasswordInput, setWebPasswordInput] = useState('');
  const [webRestorePasswordInput, setWebRestorePasswordInput] = useState('');
  const [webRpIdInput, setWebRpIdInput] = useState('');
  const [webCertPathInput, setWebCertPathInput] = useState('');
  const [webKeyPathInput, setWebKeyPathInput] = useState('');
  const [generatedEnrollUrl, setGeneratedEnrollUrl] = useState<string | null>(null);
  const [generatedEnrollExpiresAt, setGeneratedEnrollExpiresAt] = useState<number | null>(null);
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

  // Keep Passkey RP ID and Custom TLS inputs in sync with live snapshots when their editors are closed
  useEffect(() => {
    const web = snap?.web;
    if (!web) return;
    if (!showPasskeyPanel && !showWebSetup) {
      setWebRpIdInput(web.passkeyRpId ?? '');
    }
    if (!showCustomTlsForm) {
      setWebCertPathInput(web.customTlsCertPath ?? '');
      setWebKeyPathInput(web.customTlsKeyPath ?? '');
    }
  }, [
    snap?.web?.passkeyRpId,
    snap?.web?.customTlsCertPath,
    snap?.web?.customTlsKeyPath,
    showPasskeyPanel,
    showWebSetup,
    showCustomTlsForm,
  ]);

  // Clear expired Passkey enroll links automatically once expiresAt passes
  useEffect(() => {
    if (!generatedEnrollUrl || !generatedEnrollExpiresAt) return undefined;
    const remainingMs = generatedEnrollExpiresAt - Date.now();
    if (remainingMs <= 0) {
      setGeneratedEnrollUrl(null);
      setGeneratedEnrollExpiresAt(null);
      return undefined;
    }
    const timer = setTimeout(() => {
      setGeneratedEnrollUrl(null);
      setGeneratedEnrollExpiresAt(null);
    }, remainingMs + 250);
    return () => clearTimeout(timer);
  }, [generatedEnrollUrl, generatedEnrollExpiresAt]);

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
    const canQuickEnable =
      web.hasPassword ||
      (web.authMode === 'passkey-only' &&
        (verifiedPasskeys.length > 0 || web.hasPendingEnrollToken));
    const canTogglePasskeyOnly = web.authMode === 'passkey-only' || verifiedPasskeys.length > 0;
    const isInvalidRpId = isInvalidPasskeyRpIdInput(webRpIdInput);
    const webRpIdDirty = webRpIdInput.trim().toLowerCase() !== (web.passkeyRpId ?? '').toLowerCase();
    const webTlsDirty =
      webCertPathInput.trim() !== (web.customTlsCertPath ?? '') ||
      webKeyPathInput.trim() !== (web.customTlsKeyPath ?? '');
    const webPort = web.listenPort ?? snap?.listenPort ?? snap?.preferences.port ?? 8787;

    const authModeLabel =
      web.authMode === 'passkey-only'
        ? t('settings.mesh.webAuthModePasskeyOnly')
        : web.passkeys.length > 0 || web.authMode === 'password-and-passkey'
          ? t('settings.mesh.webAuthModePasswordAndPasskey')
          : t('settings.mesh.webAuthModePassword');

    const passkeyConfigured = web.passkeys.length > 0 || Boolean(web.passkeyRpId);
    const passkeySummaryParts: string[] = [];
    if (web.passkeyRpId) {
      passkeySummaryParts.push(web.passkeyRpId);
    }
    if (web.authMode === 'passkey-only') {
      passkeySummaryParts.push(t('settings.mesh.webAuthModePasskeyOnly'));
    } else if (web.passkeys.length > 0) {
      passkeySummaryParts.push(t('settings.mesh.webAuthModePasswordAndPasskey'));
    }
    const passkeyHelperText =
      passkeySummaryParts.length > 0
        ? passkeySummaryParts.join(' · ')
        : t('settings.mesh.webPasskeyUnconfiguredHelper');

    const hasCredentials = web.hasPassword || web.passkeys.length > 0;
    const showTlsRow = web.enabled || Boolean(web.customTlsCertPath);
    const showEmergencyResetRow = web.enabled || hasCredentials;

    const handleDisableWeb = () =>
      void runAction('web-disable', async () => {
        const next = await bridge?.disableMeshWeb?.();
        if (next) setSnap(next);
        setGeneratedEnrollUrl(null);
        setGeneratedEnrollExpiresAt(null);
        setEditingWebPassword(false);
        setShowRestorePasswordForm(false);
        setConfirmWebReset(false);
        setNotice(t('settings.mesh.webSavedNotice'));
      });

    const handleQuickEnableWeb = () =>
      void runAction('web-enable', async () => {
        const res = await bridge?.enableMeshWeb?.({});
        if (res?.snapshot) setSnap(res.snapshot);
        setNotice(t('settings.mesh.webSavedNotice'));
      });

    return (
      <div {...stylex.props(styles.webSectionWrap)}>
        <CompactSection
          title={t('settings.mesh.webSection')}
          headerRight={
            <span
              {...stylex.props(
                styles.modeBadge,
                web.enabled ? styles.modeBadgeActive : undefined
              )}
            >
              <span
                {...stylex.props(
                  styles.statusDot,
                  web.enabled ? styles.dotRunning : styles.dotStopped
                )}
              />
              {web.enabled
                ? t('settings.mesh.webEnabledBadge')
                : t('settings.mesh.webDisabledBadge')}
            </span>
          }
          boxed
        >
          {/* 1. Primary Toggle & Guided Initial Setup */}
          <div key="web-toggle">
            <CompactRow
              leading={
                <span
                  {...stylex.props(
                    styles.deviceIconBadge,
                    web.enabled && styles.deviceIconBadgeActive
                  )}
                >
                  <Globe {...stylex.props(styles.icon14)} aria-hidden="true" />
                </span>
              }
              label={t('settings.mesh.webToggleLabel')}
              helper={
                web.enabled
                  ? `HTTPS :${webPort} · ${authModeLabel}`
                  : t('settings.mesh.webLead')
              }
            >
              {web.enabled || canQuickEnable ? (
                <Switch
                  checked={web.enabled}
                  disabled={
                    busy || (web.enabled ? !bridge?.disableMeshWeb : !bridge?.enableMeshWeb)
                  }
                  onCheckedChange={(checked) => {
                    if (checked) {
                      handleQuickEnableWeb();
                    } else {
                      handleDisableWeb();
                    }
                  }}
                />
              ) : (
                <Button
                  size="small"
                  variant={showWebSetup ? 'ghost' : 'primary'}
                  disabled={busy || !bridge?.enableMeshWeb}
                  onClick={() => {
                    setShowWebSetup((v) => !v);
                    setWebPasswordInput('');
                  }}
                >
                  {showWebSetup
                    ? t('settings.mesh.webResetCancelButton')
                    : t('settings.mesh.webEnableButton')}
                </Button>
              )}
            </CompactRow>

            {!web.enabled && showWebSetup ? (
              <div {...stylex.props(styles.attachedPanelWrap)}>
                <div {...stylex.props(styles.subPanel)}>
                  <div {...stylex.props(styles.segmentedTrack2)} role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={webSetupMode === 'password'}
                      onClick={() => setWebSetupMode('password')}
                      {...stylex.props(
                        styles.segmentedItem,
                        webSetupMode === 'password' && styles.segmentedItemActive
                      )}
                    >
                      <Lock {...stylex.props(styles.icon14)} aria-hidden="true" />
                      {t('settings.mesh.webSetupModePassword')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={webSetupMode === 'passkey-only'}
                      onClick={() => setWebSetupMode('passkey-only')}
                      {...stylex.props(
                        styles.segmentedItem,
                        webSetupMode === 'passkey-only' && styles.segmentedItemActive
                      )}
                    >
                      <Fingerprint {...stylex.props(styles.icon14)} aria-hidden="true" />
                      {t('settings.mesh.webSetupModePasskeyOnly')}
                    </button>
                  </div>

                  {webSetupMode === 'password' ? (
                    <div {...stylex.props(styles.formStack)}>
                      <div {...stylex.props(styles.fieldGroup)}>
                        <label {...stylex.props(styles.fieldLabel)}>
                          {t('settings.mesh.webPasswordLabel')}
                        </label>
                        <PasswordInput
                          size="small"
                          className={stylex.props(styles.inputFull).className}
                          placeholder={t('settings.mesh.webPasswordPlaceholder')}
                          value={webPasswordInput}
                          onChange={(e) => setWebPasswordInput(e.target.value)}
                        />
                      </div>
                      <p {...stylex.props(styles.panelDesc)}>
                        {t('settings.mesh.webToggleHelper')}
                      </p>
                      <div {...stylex.props(styles.cardFooterEnd)}>
                        <Button
                          size="small"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            setShowWebSetup(false);
                            setWebPasswordInput('');
                          }}
                        >
                          {t('settings.mesh.webResetCancelButton')}
                        </Button>
                        <Button
                          size="small"
                          variant="primary"
                          disabled={busy || webPasswordInput.length < 8 || !bridge?.enableMeshWeb}
                          onClick={() =>
                            void runAction('web-enable', async () => {
                              const res = await bridge?.enableMeshWeb?.({
                                password: webPasswordInput,
                              });
                              if (res?.snapshot) setSnap(res.snapshot);
                              setWebPasswordInput('');
                              setShowWebSetup(false);
                              setNotice(t('settings.mesh.webSavedNotice'));
                            })
                          }
                        >
                          {busyAction === 'web-enable' ? <Spinner size="small" /> : null}
                          {t('settings.mesh.webEnableButton')}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div {...stylex.props(styles.formStack)}>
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
                      {isInvalidRpId ? (
                        <div {...stylex.props(styles.alertBanner, styles.alertWarning)}>
                          <div {...stylex.props(styles.alertLeft)}>
                            <ShieldAlert {...stylex.props(styles.icon16)} aria-hidden="true" />
                            <span>{t('settings.mesh.webPasskeyRpIdHint')}</span>
                          </div>
                        </div>
                      ) : (
                        <p {...stylex.props(styles.panelDesc)}>
                          {t('settings.mesh.webPasskeyRpIdHint')}
                        </p>
                      )}
                      <div {...stylex.props(styles.cardFooterEnd)}>
                        <Button
                          size="small"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => setShowWebSetup(false)}
                        >
                          {t('settings.mesh.webResetCancelButton')}
                        </Button>
                        <Button
                          size="small"
                          variant="primary"
                          disabled={
                            busy ||
                            !webRpIdInput.trim() ||
                            isInvalidRpId ||
                            !bridge?.enableMeshWeb
                          }
                          onClick={() =>
                            void runAction('web-enable-passkey-only', async () => {
                              const res = await bridge?.enableMeshWeb?.({
                                passkeyOnly: true,
                                rpId: webRpIdInput.trim(),
                              });
                              if (res?.snapshot) setSnap(res.snapshot);
                              if (res?.enrollUrl) {
                                setGeneratedEnrollUrl(res.enrollUrl);
                                setGeneratedEnrollExpiresAt(
                                  res.enrollTokenExpiresAt ?? Date.now() + 5 * 60_000
                                );
                                setShowPasskeyPanel(true);
                              }
                              setShowWebSetup(false);
                              setNotice(t('settings.mesh.webSavedNotice'));
                            })
                          }
                        >
                          {busyAction === 'web-enable-passkey-only' ? (
                            <Spinner size="small" />
                          ) : null}
                          {t('settings.mesh.webPasskeyOnlyInitialButton')}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </div>

          {/* 2. Access URLs + Root CA Trust Page */}
          {web.enabled && (web.urls.length > 0 || web.bootstrapUrl) ? (
            <div key="web-urls" {...stylex.props(styles.sectionBlock)}>
              <span {...stylex.props(styles.fieldLabel)}>{t('settings.mesh.webUrlsLabel')}</span>
              <div {...stylex.props(styles.compactList)}>
                {web.urls.map((url) => {
                  const copyKey = `web-url-${url}`;
                  return (
                    <div key={url} {...stylex.props(styles.monoBoxRow)}>
                      <span
                        {...stylex.props(
                          styles.modeBadge,
                          styles.modeBadgeActive,
                          styles.urlKindTag
                        )}
                      >
                        HTTPS
                      </span>
                      <span {...stylex.props(styles.monoBoxText)}>{url}</span>
                      <div {...stylex.props(styles.urlActions)}>
                        <Button
                          size="mini"
                          variant="secondary"
                          icon
                          title={t('settings.mesh.webCopyUrlAction')}
                          aria-label={t('settings.mesh.webCopyUrlAction')}
                          onClick={() => void copyValue(copyKey, url)}
                        >
                          {copiedKey === copyKey ? (
                            <Check {...stylex.props(styles.icon14)} />
                          ) : (
                            <Copy {...stylex.props(styles.icon14)} />
                          )}
                        </Button>
                        <Button
                          size="mini"
                          variant="ghost"
                          icon
                          title={t('settings.mesh.webOpenUrlAction')}
                          aria-label={t('settings.mesh.webOpenUrlAction')}
                          onClick={() => void openExternalUrl(url)}
                        >
                          <ArrowUpRight {...stylex.props(styles.icon14)} />
                        </Button>
                      </div>
                    </div>
                  );
                })}
                {web.bootstrapUrl ? (
                  <div {...stylex.props(styles.monoBoxRow)}>
                    <span
                      {...stylex.props(styles.modeBadge, styles.urlKindTag)}
                      title={t('settings.mesh.webBootstrapLabel')}
                    >
                      Root CA
                    </span>
                    <span {...stylex.props(styles.monoBoxText)}>{web.bootstrapUrl}</span>
                    <div {...stylex.props(styles.urlActions)}>
                      <Button
                        size="mini"
                        variant="secondary"
                        icon
                        title={t('settings.mesh.webCopyUrlAction')}
                        aria-label={t('settings.mesh.webCopyUrlAction')}
                        onClick={() => void copyValue('web-bootstrap', web.bootstrapUrl!)}
                      >
                        {copiedKey === 'web-bootstrap' ? (
                          <Check {...stylex.props(styles.icon14)} />
                        ) : (
                          <Copy {...stylex.props(styles.icon14)} />
                        )}
                      </Button>
                      <Button
                        size="mini"
                        variant="ghost"
                        icon
                        title={t('settings.mesh.webOpenUrlAction')}
                        aria-label={t('settings.mesh.webOpenUrlAction')}
                        onClick={() => void openExternalUrl(web.bootstrapUrl!)}
                      >
                        <ArrowUpRight {...stylex.props(styles.icon14)} />
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
              {web.bootstrapUrl && !web.customTlsCertPath ? (
                <p {...stylex.props(styles.panelDesc)}>{t('settings.mesh.webBootstrapHint')}</p>
              ) : null}
            </div>
          ) : null}

          {/* 3. Independent Web Access Password */}
          {web.enabled ? (
            <div key="web-password">
              <CompactRow
                leading={
                  <span {...stylex.props(styles.deviceIconBadge)}>
                    <Lock {...stylex.props(styles.icon14)} aria-hidden="true" />
                  </span>
                }
                label={t('settings.mesh.webPasswordLabel')}
                helper={
                  web.authMode === 'passkey-only'
                    ? t('settings.mesh.webPasswordDisabledHelper')
                    : t('settings.mesh.webPasswordConfiguredHelper')
                }
                disabled={web.authMode === 'passkey-only'}
              >
                {web.authMode === 'passkey-only' ? (
                  <span {...stylex.props(styles.modeBadge)}>
                    {t('settings.mesh.webDisabledBadge')}
                  </span>
                ) : (
                  <Button
                    size="small"
                    variant={editingWebPassword ? 'ghost' : 'secondary'}
                    disabled={busy || !bridge?.setMeshWebPassword}
                    onClick={() => {
                      setEditingWebPassword((v) => !v);
                      setWebPasswordInput('');
                    }}
                  >
                    {editingWebPassword
                      ? t('settings.mesh.webResetCancelButton')
                      : t('settings.mesh.webUpdatePasswordButton')}
                  </Button>
                )}
              </CompactRow>

              {editingWebPassword && web.authMode !== 'passkey-only' ? (
                <div {...stylex.props(styles.attachedPanelWrap)}>
                  <div {...stylex.props(styles.subPanel)}>
                    <div {...stylex.props(styles.inlineInputRow)}>
                      <div {...stylex.props(styles.flexGrow)}>
                        <PasswordInput
                          size="small"
                          className={stylex.props(styles.inputFull).className}
                          placeholder={t('settings.mesh.webPasswordPlaceholder')}
                          value={webPasswordInput}
                          onChange={(e) => setWebPasswordInput(e.target.value)}
                        />
                      </div>
                      <Button
                        size="small"
                        variant="primary"
                        disabled={busy || webPasswordInput.length < 8 || !bridge?.setMeshWebPassword}
                        onClick={() =>
                          void runAction('web-password', async () => {
                            const next = await bridge?.setMeshWebPassword?.(webPasswordInput);
                            if (next) setSnap(next);
                            setWebPasswordInput('');
                            setEditingWebPassword(false);
                            setNotice(t('settings.mesh.webSavedNotice'));
                          })
                        }
                      >
                        {busyAction === 'web-password' ? <Spinner size="small" /> : null}
                        {t('settings.mesh.webSavePasswordButton')}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 4. Passkeys (WebAuthn) — RP ID, Enrollment, Registered Keys & Enforcement */}
          {web.enabled ? (
            <div key="web-passkeys">
              <CompactRow
                leading={
                  <span {...stylex.props(styles.deviceIconBadge)}>
                    <Fingerprint {...stylex.props(styles.icon14)} aria-hidden="true" />
                  </span>
                }
                label={t('settings.mesh.webPasskeySection')}
                helper={passkeyHelperText}
              >
                <div {...stylex.props(styles.inlineRow)}>
                  {web.passkeys.length > 0 ? (
                    <span
                      {...stylex.props(
                        styles.modeBadge,
                        verifiedPasskeys.length > 0 ? styles.modeBadgeActive : undefined
                      )}
                    >
                      {web.passkeys.length}
                    </span>
                  ) : null}
                  <Button
                    size="small"
                    variant="secondary"
                    onClick={() => setShowPasskeyPanel((v) => !v)}
                  >
                    {passkeyConfigured
                      ? t('settings.mesh.webPasskeyManageButton')
                      : t('settings.mesh.webPasskeyConfigureButton')}
                    {showPasskeyPanel ? (
                      <ChevronDown {...stylex.props(styles.icon14)} aria-hidden="true" />
                    ) : (
                      <ChevronRight {...stylex.props(styles.icon14)} aria-hidden="true" />
                    )}
                  </Button>
                </div>
              </CompactRow>

              {showPasskeyPanel ? (
                <div {...stylex.props(styles.attachedPanelWrap)}>
                  <div {...stylex.props(styles.subPanel)}>
                    {/* 4a. Passkey Domain (RP ID) */}
                    <div {...stylex.props(styles.fieldGroup)}>
                      <label {...stylex.props(styles.fieldLabel)}>
                        {t('settings.mesh.webPasskeyRpIdLabel')}
                      </label>
                      <div {...stylex.props(styles.inlineInputRow)}>
                        <div {...stylex.props(styles.flexGrow)}>
                          <Input
                            size="small"
                            xstyle={styles.inputFull}
                            placeholder={t('settings.mesh.webPasskeyRpIdPlaceholder')}
                            value={webRpIdInput}
                            onChange={(e) => setWebRpIdInput(e.target.value)}
                          />
                        </div>
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={
                            busy ||
                            isInvalidRpId ||
                            !webRpIdDirty ||
                            !bridge?.setMeshWebPasskeyRpConfig
                          }
                          onClick={() =>
                            void runAction('web-rpid', async () => {
                              const next = await bridge?.setMeshWebPasskeyRpConfig?.({
                                rpId: webRpIdInput.trim() || null,
                              });
                              if (next) {
                                setSnap(next);
                                setWebRpIdInput(next.web?.passkeyRpId ?? '');
                              }
                              setNotice(t('settings.mesh.webSavedNotice'));
                            })
                          }
                        >
                          {busyAction === 'web-rpid' ? <Spinner size="small" /> : null}
                          {t('settings.mesh.webSaveRpIdButton')}
                        </Button>
                      </div>
                      {isInvalidRpId ? (
                        <div {...stylex.props(styles.alertBanner, styles.alertWarning)}>
                          <div {...stylex.props(styles.alertLeft)}>
                            <ShieldAlert {...stylex.props(styles.icon16)} aria-hidden="true" />
                            <span>{t('settings.mesh.webPasskeyRpIdHint')}</span>
                          </div>
                        </div>
                      ) : (
                        <p {...stylex.props(styles.panelDesc)}>
                          {t('settings.mesh.webPasskeyRpIdHint')}
                        </p>
                      )}
                    </div>

                    {/* 4b. Registered Passkeys + One-Time Enroll Link */}
                    <div {...stylex.props(styles.formStack, styles.subPanelDivider)}>
                      <div {...stylex.props(styles.fieldHeader)}>
                        <span {...stylex.props(styles.sectionSubHeading)}>
                          {t('settings.mesh.webPasskeyListHeading')}
                          <span {...stylex.props(styles.modeBadge)}>{web.passkeys.length}</span>
                        </span>
                        <Button
                          size="mini"
                          variant="secondary"
                          disabled={busy || isInvalidRpId || !bridge?.createMeshWebEnrollLink}
                          onClick={() =>
                            void runAction('web-enroll-link', async () => {
                              const res = await bridge?.createMeshWebEnrollLink?.({
                                rpId: webRpIdInput.trim() || undefined,
                              });
                              if (res?.snapshot) setSnap(res.snapshot);
                              if (res?.enrollUrl) {
                                setGeneratedEnrollUrl(res.enrollUrl);
                                setGeneratedEnrollExpiresAt(
                                  res.expiresAt ?? Date.now() + 5 * 60_000
                                );
                              }
                            })
                          }
                        >
                          {busyAction === 'web-enroll-link' ? (
                            <Spinner size="small" />
                          ) : (
                            <Plus {...stylex.props(styles.icon14)} aria-hidden="true" />
                          )}
                          {t('settings.mesh.webCreateEnrollLinkButton')}
                        </Button>
                      </div>

                      {generatedEnrollUrl ? (
                        <div {...stylex.props(styles.fieldGroup)}>
                          <div {...stylex.props(styles.fieldHeader)}>
                            <span {...stylex.props(styles.fieldLabel)}>
                              {t('settings.mesh.webEnrollLinkLabel')}
                            </span>
                            <Button
                              size="mini"
                              variant="ghost"
                              icon
                              aria-label={t('common.close')}
                              onClick={() => {
                                setGeneratedEnrollUrl(null);
                                setGeneratedEnrollExpiresAt(null);
                              }}
                            >
                              <X {...stylex.props(styles.icon14)} />
                            </Button>
                          </div>
                          <div {...stylex.props(styles.monoBoxRow)}>
                            <span {...stylex.props(styles.monoBoxText)}>{generatedEnrollUrl}</span>
                            <div {...stylex.props(styles.urlActions)}>
                              <Button
                                size="mini"
                                variant="secondary"
                                icon
                                title={t('settings.mesh.webCopyUrlAction')}
                                aria-label={t('settings.mesh.webCopyUrlAction')}
                                onClick={() => void copyValue('web-enroll', generatedEnrollUrl)}
                              >
                                {copiedKey === 'web-enroll' ? (
                                  <Check {...stylex.props(styles.icon14)} />
                                ) : (
                                  <Copy {...stylex.props(styles.icon14)} />
                                )}
                              </Button>
                              <Button
                                size="mini"
                                variant="ghost"
                                icon
                                title={t('settings.mesh.webOpenUrlAction')}
                                aria-label={t('settings.mesh.webOpenUrlAction')}
                                onClick={() => void openExternalUrl(generatedEnrollUrl)}
                              >
                                <ArrowUpRight {...stylex.props(styles.icon14)} />
                              </Button>
                            </div>
                          </div>
                        </div>
                      ) : null}

                      {web.passkeys.length === 0 ? (
                        <p {...stylex.props(styles.panelDesc)}>
                          {t('settings.mesh.webNoPasskeysHint')}
                        </p>
                      ) : (
                        <div {...stylex.props(styles.recordList)}>
                          {web.passkeys.map((pk, idx) => {
                            const lastUsedText = formatWebSessionTimestamp(pk.lastUsedAt);
                            return (
                              <div
                                key={pk.credentialId}
                                {...stylex.props(
                                  styles.recordRow,
                                  idx > 0 && styles.recordRowRuled
                                )}
                              >
                                <div {...stylex.props(styles.recordText)}>
                                  <div {...stylex.props(styles.recordTitleRow)}>
                                    <span {...stylex.props(styles.recordTitle)}>{pk.label}</span>
                                    <span
                                      {...stylex.props(
                                        styles.modeBadge,
                                        pk.verifiedAssertion ? styles.modeBadgeActive : undefined
                                      )}
                                    >
                                      {pk.verifiedAssertion
                                        ? t('settings.mesh.webPasskeyVerifiedBadge')
                                        : t('settings.mesh.webPasskeyPendingBadge')}
                                    </span>
                                    {pk.backedUp ? (
                                      <span {...stylex.props(styles.modeBadge)}>
                                        {t('settings.mesh.webPasskeySyncedBadge')}
                                      </span>
                                    ) : null}
                                  </div>
                                  <p {...stylex.props(styles.recordSub)}>
                                    {pk.rpId}
                                    {lastUsedText
                                      ? ` · ${t('settings.mesh.webSessionLastActive')} ${lastUsedText}`
                                      : ''}
                                  </p>
                                </div>
                                <Button
                                  size="mini"
                                  variant="ghost"
                                  tone="destructive"
                                  icon
                                  title={t('settings.mesh.webPasskeyRevokeAction')}
                                  aria-label={t('settings.mesh.webPasskeyRevokeAction')}
                                  disabled={
                                    busy ||
                                    (web.authMode === 'passkey-only' &&
                                      pk.verifiedAssertion &&
                                      verifiedPasskeys.length <= 1) ||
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
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* 4c. Passkey-Only Enforcement Switch */}
                    <div {...stylex.props(styles.formStack, styles.subPanelDivider)}>
                      <div {...stylex.props(styles.subPanelRow)}>
                        <div {...stylex.props(styles.subPanelRowText)}>
                          <p
                            {...stylex.props(
                              styles.subPanelRowTitle,
                              !canTogglePasskeyOnly && styles.subPanelRowTitleDisabled
                            )}
                          >
                            {t('settings.mesh.webPasskeyOnlyLabel')}
                          </p>
                          <p {...stylex.props(styles.panelDesc)}>
                            {t('settings.mesh.webPasskeyOnlyHelper')}
                          </p>
                        </div>
                        <Switch
                          checked={web.authMode === 'passkey-only'}
                          disabled={busy || !canTogglePasskeyOnly || !bridge?.setMeshWebAuthMode}
                          onCheckedChange={(checked) => {
                            if (checked) {
                              setShowRestorePasswordForm(false);
                              void runAction('web-passkey-only-on', async () => {
                                const next = await bridge?.setMeshWebAuthMode?.({
                                  mode: 'passkey-only',
                                });
                                if (next) setSnap(next);
                                setEditingWebPassword(false);
                                setNotice(t('settings.mesh.webSavedNotice'));
                              });
                            } else {
                              setShowRestorePasswordForm(true);
                              setWebRestorePasswordInput('');
                            }
                          }}
                        />
                      </div>

                      {showRestorePasswordForm && web.authMode === 'passkey-only' ? (
                        <div {...stylex.props(styles.formStack)}>
                          <p {...stylex.props(styles.panelDesc)}>
                            {t('settings.mesh.webRestorePasswordHint')}
                          </p>
                          <div {...stylex.props(styles.inlineInputRow)}>
                            <div {...stylex.props(styles.flexGrow)}>
                              <PasswordInput
                                size="small"
                                className={stylex.props(styles.inputFull).className}
                                placeholder={t('settings.mesh.webPasswordPlaceholder')}
                                value={webRestorePasswordInput}
                                onChange={(e) => setWebRestorePasswordInput(e.target.value)}
                              />
                            </div>
                            <Button
                              size="small"
                              variant="primary"
                              disabled={
                                busy ||
                                webRestorePasswordInput.length < 8 ||
                                !bridge?.setMeshWebAuthMode
                              }
                              onClick={() =>
                                void runAction('web-passkey-only-off', async () => {
                                  const next = await bridge?.setMeshWebAuthMode?.({
                                    mode: 'password-and-passkey',
                                    newPassword: webRestorePasswordInput,
                                  });
                                  if (next) setSnap(next);
                                  setWebRestorePasswordInput('');
                                  setShowRestorePasswordForm(false);
                                  setNotice(t('settings.mesh.webSavedNotice'));
                                })
                              }
                            >
                              {busyAction === 'web-passkey-only-off' ? (
                                <Spinner size="small" />
                              ) : null}
                              {t('settings.mesh.webRestorePasswordButton')}
                            </Button>
                            <Button
                              size="small"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => {
                                setShowRestorePasswordForm(false);
                                setWebRestorePasswordInput('');
                              }}
                            >
                              {t('settings.mesh.webResetCancelButton')}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 5. Active Browser Sessions */}
          {web.enabled ? (
            <div key="web-sessions" {...stylex.props(styles.sectionBlock)}>
              <div {...stylex.props(styles.fieldHeader)}>
                <span {...stylex.props(styles.sectionSubHeading)}>
                  {t('settings.mesh.webSessionsSection')}
                  <span {...stylex.props(styles.modeBadge)}>{web.activeSessions.length}</span>
                </span>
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
              </div>

              {web.activeSessions.length === 0 ? (
                <p {...stylex.props(styles.panelDesc)}>
                  {t('settings.mesh.webNoSessionsHint')}
                </p>
              ) : (
                <div {...stylex.props(styles.recordList)}>
                  {web.activeSessions.map((sess, idx) => {
                    const client = parseWebSessionUserAgent(sess.userAgent);
                    const lastActive = formatWebSessionTimestamp(sess.lastSeenAt);
                    const authLabel =
                      sess.authMethod === 'passkey'
                        ? t('settings.mesh.webSessionAuthPasskey')
                        : t('settings.mesh.webSessionAuthPassword');
                    return (
                      <div
                        key={sess.sessionId}
                        {...stylex.props(styles.recordRow, idx > 0 && styles.recordRowRuled)}
                      >
                        <div {...stylex.props(styles.recordIdentity)}>
                          <span {...stylex.props(styles.deviceIconBadge)}>
                            {client.deviceKind === 'mobile' ? (
                              <Smartphone {...stylex.props(styles.icon14)} aria-hidden="true" />
                            ) : client.deviceKind === 'desktop' ? (
                              <Laptop {...stylex.props(styles.icon14)} aria-hidden="true" />
                            ) : (
                              <Globe {...stylex.props(styles.icon14)} aria-hidden="true" />
                            )}
                          </span>
                          <div {...stylex.props(styles.recordText)}>
                            <div {...stylex.props(styles.recordTitleRow)}>
                              <span {...stylex.props(styles.recordTitle)}>{client.label}</span>
                              <span
                                {...stylex.props(
                                  styles.modeBadge,
                                  sess.authMethod === 'passkey'
                                    ? styles.modeBadgeAccent
                                    : undefined
                                )}
                              >
                                {authLabel}
                              </span>
                            </div>
                            <p {...stylex.props(styles.recordSub)} title={sess.userAgent}>
                              {sess.remoteIp || 'local'}
                              {lastActive
                                ? ` · ${t('settings.mesh.webSessionLastActive')} ${lastActive}`
                                : ''}
                            </p>
                          </div>
                        </div>
                        <Button
                          size="mini"
                          variant="ghost"
                          tone="destructive"
                          icon
                          title={t('settings.mesh.webSessionRevokeAction')}
                          aria-label={t('settings.mesh.webSessionRevokeAction')}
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
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          {/* 6. HTTPS Certificate (Collapsed summary by default) */}
          {showTlsRow ? (
            <div key="web-tls">
              <CompactRow
                leading={
                  <span {...stylex.props(styles.deviceIconBadge)}>
                    <ShieldCheck {...stylex.props(styles.icon14)} aria-hidden="true" />
                  </span>
                }
                label={t('settings.mesh.webTlsSection')}
                helper={
                  web.customTlsCertPath ? (
                    <span title={web.customTlsCertPath}>
                      {t('settings.mesh.webTlsCustomActiveLabel')} ·{' '}
                      {formatCompactFilePath(web.customTlsCertPath)}
                    </span>
                  ) : (
                    t('settings.mesh.webTlsDefaultHint')
                  )
                }
              >
                <Button
                  size="small"
                  variant="secondary"
                  onClick={() => setShowCustomTlsForm((v) => !v)}
                >
                  {t('settings.mesh.webTlsConfigureButton')}
                  {showCustomTlsForm ? (
                    <ChevronDown {...stylex.props(styles.icon14)} aria-hidden="true" />
                  ) : (
                    <ChevronRight {...stylex.props(styles.icon14)} aria-hidden="true" />
                  )}
                </Button>
              </CompactRow>

              {showCustomTlsForm ? (
                <div {...stylex.props(styles.attachedPanelWrap)}>
                  <div {...stylex.props(styles.subPanel)}>
                    <div {...stylex.props(styles.formGrid2)}>
                      <div {...stylex.props(styles.fieldGroup)}>
                        <label {...stylex.props(styles.fieldLabel)}>
                          {t('settings.mesh.webTlsCertLabel')}
                        </label>
                        <Input
                          size="small"
                          xstyle={styles.inputFull}
                          placeholder={t('settings.mesh.webTlsCertPlaceholder')}
                          value={webCertPathInput}
                          onChange={(e) => setWebCertPathInput(e.target.value)}
                        />
                      </div>
                      <div {...stylex.props(styles.fieldGroup)}>
                        <label {...stylex.props(styles.fieldLabel)}>
                          {t('settings.mesh.webTlsKeyLabel')}
                        </label>
                        <Input
                          size="small"
                          xstyle={styles.inputFull}
                          placeholder={t('settings.mesh.webTlsKeyPlaceholder')}
                          value={webKeyPathInput}
                          onChange={(e) => setWebKeyPathInput(e.target.value)}
                        />
                      </div>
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
                              setShowCustomTlsForm(false);
                              setNotice(t('settings.mesh.webSavedNotice'));
                            })
                          }
                        >
                          {t('settings.mesh.webTlsResetButton')}
                        </Button>
                      ) : null}
                      <Button
                        size="small"
                        variant="primary"
                        disabled={
                          busy ||
                          !webCertPathInput.trim() ||
                          !webKeyPathInput.trim() ||
                          !webTlsDirty ||
                          !bridge?.setMeshWebCustomTlsCert
                        }
                        onClick={() =>
                          void runAction('web-cert-set', async () => {
                            const next = await bridge?.setMeshWebCustomTlsCert?.({
                              certPath: webCertPathInput.trim(),
                              keyPath: webKeyPathInput.trim(),
                            });
                            if (next) setSnap(next);
                            setShowCustomTlsForm(false);
                            setNotice(t('settings.mesh.webSavedNotice'));
                          })
                        }
                      >
                        {busyAction === 'web-cert-set' ? <Spinner size="small" /> : null}
                        {t('settings.mesh.webTlsSaveButton')}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 7. Isolated Emergency Auth Reset (Danger Zone) */}
          {showEmergencyResetRow ? (
            <CompactRow
              key="web-reset-auth"
              label={t('settings.mesh.webResetAuthButton')}
              helper={t('settings.mesh.webResetAuthHelper')}
            >
              {confirmWebReset ? (
                <div {...stylex.props(styles.inlineRow)}>
                  <Button
                    size="small"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setConfirmWebReset(false)}
                  >
                    {t('settings.mesh.webResetCancelButton')}
                  </Button>
                  <Button
                    size="small"
                    variant="destructive"
                    disabled={busy || !bridge?.resetMeshWebAuth}
                    onClick={() =>
                      void runAction('web-reset-auth', async () => {
                        const next = await bridge?.resetMeshWebAuth?.({});
                        if (next) setSnap(next);
                        setConfirmWebReset(false);
                        setShowWebSetup(false);
                        setEditingWebPassword(false);
                        setShowPasskeyPanel(false);
                        setShowRestorePasswordForm(false);
                        setWebPasswordInput('');
                        setWebRestorePasswordInput('');
                        setGeneratedEnrollUrl(null);
                        setGeneratedEnrollExpiresAt(null);
                        setNotice(t('settings.mesh.webSavedNotice'));
                      })
                    }
                  >
                    {busyAction === 'web-reset-auth' ? <Spinner size="small" /> : null}
                    {t('settings.mesh.webResetConfirmButton')}
                  </Button>
                </div>
              ) : (
                <Button
                  size="small"
                  variant="ghost"
                  tone="destructive"
                  disabled={busy || !bridge?.resetMeshWebAuth}
                  onClick={() => setConfirmWebReset(true)}
                >
                  {t('settings.mesh.webResetActionButton')}
                </Button>
              )}
            </CompactRow>
          ) : null}
        </CompactSection>

        <p {...stylex.props(styles.sectionFooterNote)}>{t('settings.mesh.webSecurityNote')}</p>
      </div>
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
