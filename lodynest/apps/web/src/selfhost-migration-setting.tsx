import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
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
import { Switch } from '@lody/ui/switch';
import { Spinner } from '@lody/ui/spinner';
import { CompactRow, CompactSection } from '@/components/settings/compact-layout';
import { SettingsPageLead } from '@/components/settings/settings-page-header';
import { settingContainerClass } from '@/components/settings';
import lodyUpstreamIconUrl from '@/assets/lody-icon.png';
import lodyNestIconUrl from '../../../assets/icons/icon.png';
import {
  getDesktopBridge,
  type DesktopConflictResolution,
  type DesktopMigrationCategory,
  type DesktopMigrationConflict,
  type DesktopMigrationInfo,
  type DesktopMigrationInstallation,
  type DesktopMigrationPlan,
  type DesktopMigrationResult,
} from './desktop-bridge';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';

ensureLodyNestI18nOverlay();

const MONO = 'var(--font-mono, ui-monospace, monospace)';

const styles = stylex.create({
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[4],
  },
  // Main simplified transfer card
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
  segmentedTrack: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '4px',
    padding: '4px',
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    backgroundColor: colors.trayBackground,
  },
  segmentedItem: {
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
  endpointsRow: {
    display: 'grid',
    gridTemplateColumns: {
      default: 'minmax(0, 1fr)',
      '@media (min-width: 520px)': 'minmax(0, 1fr) auto minmax(0, 1fr)',
    },
    alignItems: 'center',
    gap: space[3],
  },
  endpointTile: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[2],
    padding: space[3],
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: colors.secondaryBackground,
    minWidth: 0,
  },
  endpointHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
  },
  endpointRole: {
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    fontWeight: 600,
    color: colors.tertiaryLabel,
    letterSpacing: '0.02em',
  },
  endpointBrandRow: {
    display: 'flex',
    alignItems: 'center',
    gap: space[2],
    minWidth: 0,
  },
  brandIconSquare: {
    width: '32px',
    height: '32px',
    borderRadius: radius.small,
    cornerShape: corner.shape,
    overflow: 'hidden',
    flexShrink: 0,
    backgroundColor: colors.background,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandImgCover: {
    width: '100%',
    height: '100%',
    display: 'block',
    objectFit: 'cover',
  },
  brandImgContain: {
    width: '22px',
    height: '22px',
    display: 'block',
    objectFit: 'contain',
  },
  endpointInfo: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
    flex: 1,
  },
  endpointName: {
    fontSize: uiText.bodySize,
    lineHeight: uiText.bodyLeading,
    fontWeight: 600,
    color: colors.label,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  endpointStats: {
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  swapButton: {
    width: '34px',
    height: '34px',
    borderRadius: radius.full,
    cornerShape: corner.round,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: {
      default: colors.background,
      ':hover': colors.hoverFill,
    },
    color: colors.label,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    flexShrink: 0,
    justifySelf: 'center',
    boxShadow: shadow.card,
    outlineStyle: 'none',
    transitionProperty: 'background-color, transform',
    transitionDuration: duration.fast,
    transitionTimingFunction: ease.standard,
  },
  cardFooter: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[3],
    paddingTop: space[3],
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.separator,
  },
  safeHint: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
  },
  safeIcon: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
    color: colors.success,
  },
  gentleHint: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    lineHeight: uiText.footnoteLeading,
    color: colors.secondaryLabel,
  },
  // Preview card
  previewCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[3],
    padding: '18px',
    borderRadius: radius.large,
    cornerShape: corner.shape,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: colors.elevatedBackground,
    boxShadow: shadow.card,
  },
  previewHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
  },
  previewTitle: {
    margin: 0,
    fontSize: uiText.headlineSize,
    lineHeight: uiText.headlineLeading,
    fontWeight: 600,
    color: colors.label,
  },
  previewSub: {
    fontSize: uiText.footnoteSize,
    color: colors.secondaryLabel,
  },
  metricsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))',
    gap: space[2],
  },
  metricTile: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    paddingInline: space[3],
    paddingBlock: space[2],
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    backgroundColor: colors.secondaryBackground,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
  },
  metricTileWarn: {
    borderColor: `color-mix(in oklab, ${colors.destructive} 45%, ${colors.separator})`,
    backgroundColor: `color-mix(in oklab, ${colors.destructive} 6%, ${colors.secondaryBackground})`,
  },
  metricValue: {
    fontSize: uiText.titleSize,
    lineHeight: uiText.titleLeading,
    fontWeight: 650,
    color: colors.label,
    fontVariantNumeric: 'tabular-nums',
  },
  metricValueWarn: {
    color: colors.destructive,
  },
  metricLabel: {
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    color: colors.secondaryLabel,
  },
  categoryList: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[1.5],
  },
  categoryRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
    paddingInline: space[2],
    paddingBlock: '5px',
    borderRadius: radius.small,
    fontSize: uiText.subheadlineSize,
    color: colors.label,
  },
  // Conflicts panel
  conflictsBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[3],
    padding: space[3],
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: `color-mix(in oklab, ${colors.warning} 45%, ${colors.separator})`,
    backgroundColor: `color-mix(in oklab, ${colors.warning} 7%, transparent)`,
  },
  conflictsHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
  },
  conflictsTitleRow: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    fontWeight: 600,
    fontSize: uiText.subheadlineSize,
    color: colors.label,
  },
  conflictWarnIcon: {
    width: '15px',
    height: '15px',
    flexShrink: 0,
    color: colors.warning,
  },
  conflictList: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[2],
    maxHeight: '280px',
    overflowY: 'auto',
  },
  conflictCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[2],
    padding: space[3],
    borderRadius: radius.small,
    cornerShape: corner.shape,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: colors.background,
  },
  conflictTop: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[1.5],
  },
  conflictTitle: {
    fontWeight: 500,
    fontSize: uiText.subheadlineSize,
    color: colors.label,
    overflowWrap: 'anywhere',
  },
  conflictDiff: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    fontSize: uiText.captionSize,
    color: colors.secondaryLabel,
    fontFamily: MONO,
    overflowWrap: 'anywhere',
  },
  pillGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space[1.5],
  },
  resolutionPill: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    borderRadius: radius.full,
    cornerShape: corner.round,
    paddingInline: '10px',
    paddingBlock: '4px',
    margin: 0,
    backgroundColor: {
      default: colors.secondaryBackground,
      ':hover': colors.hoverFill,
    },
    color: colors.secondaryLabel,
    fontFamily: 'inherit',
    fontSize: uiText.captionSize,
    fontWeight: 500,
    cursor: 'pointer',
    outlineStyle: 'none',
    transitionProperty: 'background-color, border-color, color',
    transitionDuration: duration.fast,
    transitionTimingFunction: ease.standard,
  },
  resolutionPillActive: {
    borderColor: colors.label,
    backgroundColor: colors.label,
    color: colors.background,
  },
  // Collapsible Advanced section
  disclosureShell: {
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: colors.background,
    overflow: 'hidden',
  },
  disclosureToggle: {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
    paddingInline: space[3],
    paddingBlock: '11px',
    margin: 0,
    borderWidth: 0,
    backgroundColor: {
      default: 'transparent',
      ':hover': colors.hoverFill,
    },
    color: colors.label,
    fontFamily: 'inherit',
    fontSize: uiText.subheadlineSize,
    fontWeight: 500,
    cursor: 'pointer',
    textAlign: 'start',
    outlineStyle: 'none',
  },
  disclosureLeft: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    minWidth: 0,
  },
  disclosureSummary: {
    fontSize: uiText.captionSize,
    color: colors.tertiaryLabel,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  disclosureBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[4],
    padding: space[3],
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.separator,
    backgroundColor: colors.secondaryBackground,
  },
  // Shared small primitives
  mono: {
    fontSize: uiText.captionSize,
    fontFamily: MONO,
    color: colors.secondaryLabel,
    overflowWrap: 'anywhere',
  },
  inlineControls: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space[2],
  },
  selectControl: {
    height: '30px',
    minWidth: '170px',
    maxWidth: '250px',
    paddingInline: space[2],
    borderRadius: radius.small,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors.separator,
    backgroundColor: colors.background,
    color: colors.label,
    fontSize: uiText.footnoteSize,
    fontFamily: 'inherit',
  },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1],
    paddingInline: space[2],
    paddingBlock: '2px',
    borderRadius: radius.full,
    cornerShape: corner.round,
    backgroundColor: colors.hoverFill,
    fontSize: uiText.captionSize,
    fontWeight: 500,
    color: colors.label,
    whiteSpace: 'nowrap',
  },
  badgeSuccess: {
    backgroundColor: `color-mix(in oklab, ${colors.success} 14%, transparent)`,
    color: colors.success,
  },
  badgeMuted: {
    color: colors.secondaryLabel,
  },
  badgeWarn: {
    backgroundColor: `color-mix(in oklab, ${colors.destructive} 12%, transparent)`,
    color: colors.destructive,
  },
  warnText: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    color: colors.destructive,
    lineHeight: uiText.footnoteLeading,
  },
  noteText: {
    margin: 0,
    fontSize: uiText.footnoteSize,
    color: colors.secondaryLabel,
    lineHeight: uiText.footnoteLeading,
  },
  successBanner: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[1.5],
    padding: space[3],
    borderRadius: radius.medium,
    cornerShape: corner.shape,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: `color-mix(in oklab, ${colors.success} 35%, ${colors.separator})`,
    backgroundColor: `color-mix(in oklab, ${colors.success} 8%, transparent)`,
    fontSize: uiText.footnoteSize,
    color: colors.label,
  },
  successHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
  },
  successTitle: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
    fontWeight: 600,
    color: colors.label,
  },
  footerAttribution: {
    margin: 0,
    paddingTop: space[1],
    fontSize: uiText.captionSize,
    lineHeight: uiText.captionLeading,
    color: colors.tertiaryLabel,
  },
  iconSmall: {
    width: '14px',
    height: '14px',
    flexShrink: 0,
  },
});

function buildDefaultResolutions(
  conflicts: readonly DesktopMigrationConflict[]
): Record<string, DesktopConflictResolution> {
  const map: Record<string, DesktopConflictResolution> = {};
  for (const c of conflicts) {
    map[c.id] = c.defaultResolution;
  }
  return map;
}

export function LodyNestMigrationSettingsComponent() {
  ensureLodyNestI18nOverlay();
  const { t } = useTranslation();
  const desktopBridge = getDesktopBridge();

  const [info, setInfo] = useState<DesktopMigrationInfo | null>(null);
  const [customInstalls, setCustomInstalls] = useState<DesktopMigrationInstallation[]>([]);
  const [sourceDir, setSourceDir] = useState<string>('');
  const [targetDir, setTargetDir] = useState<string>('');
  const [includeFiles, setIncludeFiles] = useState(true);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [plan, setPlan] = useState<DesktopMigrationPlan | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, DesktopConflictResolution>>({});
  const [liveResult, setLiveResult] = useState<DesktopMigrationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const allInstallations = useMemo(() => {
    const base = info?.installations ?? [];
    const seen = new Set(base.map((i) => i.dataDir));
    return [...base, ...customInstalls.filter((c) => !seen.has(c.dataDir))];
  }, [info, customInstalls]);

  const formatInstallSummary = useCallback(
    (inst: DesktopMigrationInstallation | undefined): string => {
      if (!inst || !inst.exists) {
        return t('settings.migration.notCreatedBadge', 'Not created');
      }
      if (inst.workspaces.length === 0) {
        return inst.fileCount > 0
          ? t('settings.migration.filesOnly', '{{count}} files', { count: inst.fileCount })
          : t('settings.migration.emptyData', 'No records yet');
      }
      const totals = inst.workspaces.reduce(
        (acc, ws) => ({
          chats: acc.chats + ws.conversations,
          notes: acc.notes + ws.dailyNotes,
          configs: acc.configs + ws.catalogEntries + ws.schedules + ws.tasks,
        }),
        { chats: 0, notes: 0, configs: 0 }
      );
      return t('settings.migration.summaryCounts', '{{chats}} chats · {{notes}} notes · {{configs}} configs', {
        chats: totals.chats,
        notes: totals.notes,
        configs: totals.configs,
      });
    },
    [t]
  );

  const refreshInfo = useCallback(async () => {
    if (!desktopBridge?.getMigrationInfo) return;
    setLoadingInfo(true);
    setError(null);
    try {
      const next = await desktopBridge.getMigrationInfo();
      setInfo(next);
      setSourceDir((prev) => {
        if (prev) return prev;
        const lodyOss = next.installations.find((i) => i.id === 'lody-oss');
        const lodyCloud = next.installations.find((i) => i.id === 'lody-cloud');
        const lodyNest =
          next.installations.find((i) => i.dataDir === next.activeDataDir) ??
          next.installations.find((i) => i.id === 'lodynest-local');
        if (lodyOss?.exists) return lodyOss.dataDir;
        if (lodyCloud?.exists) return lodyCloud.dataDir;
        return lodyNest?.dataDir ?? next.installations[0]?.dataDir ?? '';
      });
      setTargetDir((prev) => {
        if (prev) return prev;
        const lodyOss = next.installations.find((i) => i.id === 'lody-oss');
        const lodyCloud = next.installations.find((i) => i.id === 'lody-cloud');
        const lodyNest =
          next.installations.find((i) => i.dataDir === next.activeDataDir) ??
          next.installations.find((i) => i.id === 'lodynest-local');
        if (lodyOss?.exists || lodyCloud?.exists) {
          return next.activeDataDir || lodyNest?.dataDir || '';
        }
        return lodyOss?.dataDir ?? '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingInfo(false);
    }
  }, [desktopBridge]);

  useEffect(() => {
    void refreshInfo();
  }, [refreshInfo]);

  if (!desktopBridge?.getMigrationInfo) {
    return (
      <div data-lodynest-migration-settings="true">
        <SettingsPageLead>
          {t(
            'settings.migration.shortLead',
            'Lody and LodyNest store data independently. Move or merge data in either direction with automatic backup.'
          )}
        </SettingsPageLead>
        <div className={settingContainerClass}>
          <div {...stylex.props(styles.stack)}>
            <CompactSection>
              <CompactRow
                label={t('settings.tabs.dataMigration', 'Data Migration')}
                helper={t(
                  'settings.migration.desktopOnly',
                  'Direct local directory conversion is available in the LodyNest Desktop app or via CLI (`lodynest migrate`).'
                )}
              />
            </CompactSection>
            <p data-lodynest-attribution="true" {...stylex.props(styles.footerAttribution)}>
              {t(
                'settings.migration.footerAttribution',
                'Isolated storage & lossless Lody ⇄ LodyNest migration developed by LodyNest'
              )}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const sourceInst = allInstallations.find((i) => i.dataDir === sourceDir);
  const targetInst = allInstallations.find((i) => i.dataDir === targetDir);

  const activePreset: 'lody-to-lodynest' | 'lodynest-to-lody' | 'custom' =
    sourceInst?.kind === 'lody' && targetInst?.kind === 'lodynest'
      ? 'lody-to-lodynest'
      : sourceInst?.kind === 'lodynest' && targetInst?.kind === 'lody'
        ? 'lodynest-to-lody'
        : 'custom';

  const applyPreset = (direction: 'lody-to-lodynest' | 'lodynest-to-lody') => {
    const lodyOss = allInstallations.find((i) => i.id === 'lody-oss');
    const lodyCloud = allInstallations.find((i) => i.id === 'lody-cloud');
    const lodyNest =
      allInstallations.find((i) => i.dataDir === info?.activeDataDir) ??
      allInstallations.find((i) => i.id === 'lodynest-local');
    const bestLody = lodyOss?.exists ? lodyOss : lodyCloud?.exists ? lodyCloud : lodyOss;

    if (direction === 'lody-to-lodynest') {
      if (bestLody) setSourceDir(bestLody.dataDir);
      if (lodyNest) setTargetDir(lodyNest.dataDir);
    } else {
      if (lodyNest) setSourceDir(lodyNest.dataDir);
      if (bestLody) setTargetDir(bestLody.dataDir);
    }
    setPlan(null);
    setError(null);
  };

  const handleSwap = () => {
    setSourceDir(targetDir);
    setTargetDir(sourceDir);
    setPlan(null);
    setError(null);
  };

  const pickDirectory = async (which: 'source' | 'target') => {
    if (!desktopBridge.chooseMigrationDirectory) return;
    setError(null);
    const picked = await desktopBridge.chooseMigrationDirectory();
    if (picked.canceled) return;
    setCustomInstalls((prev) => [
      ...prev.filter((item) => item.dataDir !== picked.installation.dataDir),
      picked.installation,
    ]);
    if (which === 'source') setSourceDir(picked.installation.dataDir);
    else setTargetDir(picked.installation.dataDir);
    setPlan(null);
  };

  const handleScan = async () => {
    if (!desktopBridge.planDataMigration || !sourceDir || !targetDir) return;
    setScanning(true);
    setError(null);
    setPlan(null);
    setLiveResult(null);
    try {
      const nextPlan = await desktopBridge.planDataMigration({
        sourceDir,
        targetDir,
        includeFiles,
      });
      setPlan(nextPlan);
      setResolutions(buildDefaultResolutions(nextPlan.conflicts));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const applyBatchResolution = (resolution: DesktopConflictResolution) => {
    if (!plan) return;
    setResolutions((prev) => {
      const next = { ...prev };
      for (const c of plan.conflicts) {
        if (c.allowedResolutions.includes(resolution)) {
          next[c.id] = resolution;
        }
      }
      return next;
    });
  };

  const handleExecute = async () => {
    if (!desktopBridge.executeDataMigration || !plan) return;
    setExecuting(true);
    setError(null);
    try {
      const outcome = await desktopBridge.executeDataMigration({
        sourceDir: plan.sourceDir,
        targetDir: plan.targetDir,
        sourceWorkspaceId: plan.sourceWorkspaceId,
        targetWorkspaceId: plan.targetWorkspaceId,
        includeFiles: plan.includeFiles,
        resolutions,
      });
      if (outcome.status === 'restarting') {
        setRestarting(true);
        return;
      }
      setLiveResult(outcome.result);
      setPlan(null);
      await refreshInfo();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExecuting(false);
    }
  };

  const handleClearLastResult = async () => {
    setLiveResult(null);
    if (desktopBridge.clearLastMigrationResult) {
      await desktopBridge.clearLastMigrationResult();
      await refreshInfo();
    }
  };

  const activeResult: DesktopMigrationResult | null =
    liveResult ?? (info?.lastOutcome?.status === 'ok' ? info.lastOutcome.result : null);
  const lastErrorText =
    info?.lastOutcome?.status === 'error' ? info.lastOutcome.error : null;

  const formatCategoryCounts = (entry: DesktopMigrationPlan['counts'][number]): string => {
    const parts: string[] = [];
    if (entry.add > 0) parts.push(`+${entry.add} ${t('settings.migration.stat.add', 'new')}`);
    if (entry.merge > 0) parts.push(`~${entry.merge} ${t('settings.migration.stat.merge', 'merge')}`);
    if (entry.conflicts > 0) {
      parts.push(`!${entry.conflicts} ${t('settings.migration.stat.conflicts', 'conflicts')}`);
    }
    if (parts.length === 0 && entry.unchanged > 0) {
      parts.push(`${entry.unchanged} ${t('settings.migration.stat.unchanged', 'unchanged')}`);
    }
    return parts.join(' · ');
  };

  const sourceExists = Boolean(sourceInst?.exists);
  const canScan =
    !scanning &&
    !executing &&
    !restarting &&
    Boolean(sourceDir) &&
    Boolean(targetDir) &&
    sourceDir !== targetDir &&
    sourceExists;

  const canExecute =
    Boolean(plan) &&
    !executing &&
    !restarting &&
    !(plan?.targetDaemonRunning && !plan?.willRestartToApply) &&
    Boolean(
      plan && (plan.totals.add > 0 || plan.totals.merge > 0 || plan.totals.conflicts > 0)
    );

  const renderEndpointTile = (role: 'source' | 'target', inst: DesktopMigrationInstallation | undefined) => {
    const isCurrent = Boolean(info?.activeDataDir && inst?.dataDir === info.activeDataDir);
    const isLodyNest = inst?.kind === 'lodynest';
    const title = inst?.label || (role === 'source' ? sourceDir : targetDir) || '—';

    return (
      <div {...stylex.props(styles.endpointTile)}>
        <div {...stylex.props(styles.endpointHeader)}>
          <span {...stylex.props(styles.endpointRole)}>
            {role === 'source'
              ? t('settings.migration.fromLabel', 'From')
              : t('settings.migration.toLabel', 'To')}
          </span>
          {isCurrent ? (
            <span {...stylex.props(styles.badge, styles.badgeSuccess)}>
              {t('settings.migration.activeBadge', 'Active')}
            </span>
          ) : inst?.daemonRunning ? (
            <span {...stylex.props(styles.badge, styles.badgeWarn)}>
              {t('settings.migration.daemonRunningBadge', 'Running')}
            </span>
          ) : inst?.exists ? (
            <span {...stylex.props(styles.badge)}>
              {t('settings.migration.detectedBadge', 'Detected')}
            </span>
          ) : (
            <span {...stylex.props(styles.badge, styles.badgeMuted)}>
              {t('settings.migration.notCreatedBadge', 'Not created')}
            </span>
          )}
        </div>
        <div {...stylex.props(styles.endpointBrandRow)}>
          <span {...stylex.props(styles.brandIconSquare)}>
            <img
              src={isLodyNest ? lodyNestIconUrl : lodyUpstreamIconUrl}
              alt={isLodyNest ? 'LodyNest' : 'Lody'}
              {...stylex.props(isLodyNest ? styles.brandImgCover : styles.brandImgContain)}
            />
          </span>
          <div {...stylex.props(styles.endpointInfo)}>
            <span {...stylex.props(styles.endpointName)} title={title}>
              {title}
            </span>
            <span {...stylex.props(styles.endpointStats)}>{formatInstallSummary(inst)}</span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div data-lodynest-migration-settings="true">
      <SettingsPageLead>
        {t(
          'settings.migration.shortLead',
          'Lody and LodyNest store data independently. Move or merge data in either direction with automatic backup.'
        )}
      </SettingsPageLead>
      <div className={settingContainerClass}>
        <div {...stylex.props(styles.stack)}>
          {/* 1. Simplified Visual Transfer Card */}
          <section data-migration-flow-card="true" {...stylex.props(styles.heroCard)}>
            <div role="tablist" {...stylex.props(styles.segmentedTrack)}>
              <button
                type="button"
                role="tab"
                aria-selected={activePreset === 'lody-to-lodynest'}
                disabled={scanning || executing || restarting}
                onClick={() => applyPreset('lody-to-lodynest')}
                {...stylex.props(
                  styles.segmentedItem,
                  activePreset === 'lody-to-lodynest' && styles.segmentedItemActive
                )}
              >
                {t('settings.migration.importFromLody', 'Import from Lody')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activePreset === 'lodynest-to-lody'}
                disabled={scanning || executing || restarting}
                onClick={() => applyPreset('lodynest-to-lody')}
                {...stylex.props(
                  styles.segmentedItem,
                  activePreset === 'lodynest-to-lody' && styles.segmentedItemActive
                )}
              >
                {t('settings.migration.exportToLody', 'Export to Lody')}
              </button>
            </div>

            <div {...stylex.props(styles.endpointsRow)}>
              {renderEndpointTile('source', sourceInst)}
              <button
                type="button"
                title={t('settings.migration.swap', 'Swap')}
                aria-label={t('settings.migration.swap', 'Swap')}
                disabled={scanning || executing || restarting}
                onClick={handleSwap}
                {...stylex.props(styles.swapButton)}
              >
                <ArrowLeftRight {...stylex.props(styles.iconSmall)} aria-hidden="true" />
              </button>
              {renderEndpointTile('target', targetInst)}
            </div>

            {!sourceExists && !loadingInfo ? (
              <p {...stylex.props(styles.gentleHint)}>
                {t(
                  'settings.migration.sourceMissingHint',
                  'No data detected at the source yet. Flip the direction or pick a folder in Advanced.'
                )}
              </p>
            ) : null}

            <div {...stylex.props(styles.cardFooter)}>
              <span {...stylex.props(styles.safeHint)}>
                <ShieldCheck {...stylex.props(styles.safeIcon)} aria-hidden="true" />
                {t(
                  'settings.migration.safeBackupHint',
                  'Auto-backups target · Source stays read-only'
                )}
              </span>
              <Button
                size="small"
                variant="primary"
                data-migration-scan-btn="true"
                disabled={!canScan}
                onClick={() => void handleScan()}
              >
                {scanning ? <Spinner size="small" /> : null}
                {scanning
                  ? t('settings.migration.scanning', 'Scanning…')
                  : t('settings.migration.previewButton', 'Scan & Preview Merge')}
              </Button>
            </div>
          </section>

          {error ? (
            <p role="alert" data-migration-error="true" {...stylex.props(styles.warnText)}>
              {error}
            </p>
          ) : null}

          {lastErrorText ? (
            <p role="alert" {...stylex.props(styles.warnText)}>
              {lastErrorText}
            </p>
          ) : null}

          {/* 2. Preview & Conflict Resolution Card (shown only after scan) */}
          {plan ? (
            <section data-migration-preview-card="true" {...stylex.props(styles.previewCard)}>
              <div {...stylex.props(styles.previewHeader)}>
                <h3 {...stylex.props(styles.previewTitle)}>
                  {t('settings.migration.previewSection', 'Merge Preview')}
                </h3>
                <span {...stylex.props(styles.previewSub)}>
                  {sourceInst?.label ?? 'Lody'} → {targetInst?.label ?? 'LodyNest'}
                </span>
              </div>

              {plan.totals.add + plan.totals.merge + plan.totals.conflicts === 0 ? (
                <p {...stylex.props(styles.noteText)}>
                  {t(
                    'settings.migration.noChanges',
                    'Target already has all items from source — nothing to merge.'
                  )}
                </p>
              ) : (
                <>
                  <div {...stylex.props(styles.metricsGrid)}>
                    <div {...stylex.props(styles.metricTile)}>
                      <span {...stylex.props(styles.metricValue)}>+{plan.totals.add}</span>
                      <span {...stylex.props(styles.metricLabel)}>
                        {t('settings.migration.stat.add', 'new')}
                      </span>
                    </div>
                    <div {...stylex.props(styles.metricTile)}>
                      <span {...stylex.props(styles.metricValue)}>{plan.totals.merge}</span>
                      <span {...stylex.props(styles.metricLabel)}>
                        {t('settings.migration.stat.merge', 'merge')}
                      </span>
                    </div>
                    <div {...stylex.props(styles.metricTile)}>
                      <span {...stylex.props(styles.metricValue)}>{plan.totals.unchanged}</span>
                      <span {...stylex.props(styles.metricLabel)}>
                        {t('settings.migration.stat.unchanged', 'unchanged')}
                      </span>
                    </div>
                    {plan.totals.conflicts > 0 ? (
                      <div {...stylex.props(styles.metricTile, styles.metricTileWarn)}>
                        <span {...stylex.props(styles.metricValue, styles.metricValueWarn)}>
                          {plan.totals.conflicts}
                        </span>
                        <span {...stylex.props(styles.metricLabel)}>
                          {t('settings.migration.stat.conflicts', 'conflicts')}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  <div {...stylex.props(styles.categoryList)}>
                    {plan.counts
                      .filter((c) => c.add + c.merge + c.conflicts > 0)
                      .map((entry) => (
                        <div key={entry.category} {...stylex.props(styles.categoryRow)}>
                          <span>
                            {t(
                              `settings.migration.cat.${entry.category as DesktopMigrationCategory}`,
                              entry.category
                            )}
                          </span>
                          <span
                            {...stylex.props(
                              styles.badge,
                              entry.conflicts > 0 && styles.badgeWarn
                            )}
                          >
                            {formatCategoryCounts(entry)}
                          </span>
                        </div>
                      ))}
                  </div>
                </>
              )}

              {plan.conflicts.length > 0 ? (
                <div data-migration-conflicts-panel="true" {...stylex.props(styles.conflictsBox)}>
                  <div {...stylex.props(styles.conflictsHeader)}>
                    <span {...stylex.props(styles.conflictsTitleRow)}>
                      <AlertTriangle {...stylex.props(styles.conflictWarnIcon)} aria-hidden="true" />
                      {t('settings.migration.conflictsTitle', 'Conflicts detected')} (
                      {plan.conflicts.length})
                    </span>
                    <div {...stylex.props(styles.inlineControls)}>
                      <Button size="small" variant="ghost" onClick={() => applyBatchResolution('merge')}>
                        {t('settings.migration.batchMerge', 'Merge all')}
                      </Button>
                      <Button
                        size="small"
                        variant="ghost"
                        onClick={() => applyBatchResolution('keep-source')}
                      >
                        {t('settings.migration.batchKeepSource', 'Use source')}
                      </Button>
                      <Button
                        size="small"
                        variant="ghost"
                        onClick={() => applyBatchResolution('keep-target')}
                      >
                        {t('settings.migration.batchKeepTarget', 'Keep target')}
                      </Button>
                      <Button
                        size="small"
                        variant="ghost"
                        onClick={() => applyBatchResolution('keep-both')}
                      >
                        {t('settings.migration.batchKeepBoth', 'Keep both')}
                      </Button>
                    </div>
                  </div>
                  <div {...stylex.props(styles.conflictList)}>
                    {plan.conflicts.map((conflict) => {
                      const currentChoice =
                        resolutions[conflict.id] ?? conflict.defaultResolution;
                      return (
                        <div
                          key={conflict.id}
                          data-migration-conflict-id={conflict.id}
                          {...stylex.props(styles.conflictCard)}
                        >
                          <div {...stylex.props(styles.conflictTop)}>
                            <span {...stylex.props(styles.conflictTitle)}>{conflict.label}</span>
                            <span {...stylex.props(styles.badge, styles.badgeWarn)}>
                              {t(`settings.migration.reason.${conflict.reason}`, conflict.reason)}
                            </span>
                          </div>
                          <div {...stylex.props(styles.conflictDiff)}>
                            <span>
                              {t('settings.migration.sourceLabel', 'Source')}:{' '}
                              {conflict.sourceSummary}
                            </span>
                            <span>
                              {t('settings.migration.targetLabel', 'Target')}:{' '}
                              {conflict.targetSummary}
                            </span>
                          </div>
                          <div {...stylex.props(styles.pillGroup)}>
                            {conflict.allowedResolutions.map((resOpt) => (
                              <button
                                key={resOpt}
                                type="button"
                                disabled={executing || restarting}
                                onClick={() =>
                                  setResolutions((prev) => ({ ...prev, [conflict.id]: resOpt }))
                                }
                                {...stylex.props(
                                  styles.resolutionPill,
                                  currentChoice === resOpt && styles.resolutionPillActive
                                )}
                              >
                                {t(`settings.migration.res.${resOpt}`, resOpt)}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {plan.willRestartToApply ? (
                <p {...stylex.props(styles.noteText)}>
                  {t(
                    'settings.migration.restartNote',
                    'Target is the currently active LodyNest directory. Confirming will safely restart LodyNest to apply the merge cleanly.'
                  )}
                </p>
              ) : null}

              {plan.targetDaemonRunning && !plan.willRestartToApply ? (
                <p role="alert" {...stylex.props(styles.warnText)}>
                  {t(
                    'settings.migration.targetRunningWarning',
                    'The target directory daemon is currently running. Close the target app before writing.'
                  )}
                </p>
              ) : null}

              <div {...stylex.props(styles.cardFooter)}>
                <Button
                  size="small"
                  variant="ghost"
                  disabled={executing || restarting}
                  onClick={() => setPlan(null)}
                >
                  {t('common.cancel', 'Cancel')}
                </Button>
                <Button
                  size="small"
                  variant="primary"
                  data-migration-execute-btn="true"
                  disabled={!canExecute}
                  onClick={() => void handleExecute()}
                >
                  {executing || restarting ? <Spinner size="small" /> : null}
                  {restarting
                    ? t('settings.migration.restarting', 'Restarting to apply merge…')
                    : executing
                      ? t('settings.migration.executing', 'Merging…')
                      : plan.willRestartToApply
                        ? t('settings.migration.executeRestartButton', 'Confirm Merge & Restart')
                        : t('settings.migration.executeButton', 'Confirm Merge')}
                </Button>
              </div>
            </section>
          ) : null}

          {/* 3. Last Migration Receipt (shown only when a result exists) */}
          {activeResult ? (
            <div data-migration-last-result="true" {...stylex.props(styles.successBanner)}>
              <div {...stylex.props(styles.successHeader)}>
                <span {...stylex.props(styles.successTitle)}>
                  <CheckCircle2 {...stylex.props(styles.safeIcon)} aria-hidden="true" />
                  {t('settings.migration.lastResultSection', 'Last Migration Result')}
                </span>
                <Button size="small" variant="ghost" onClick={() => void handleClearLastResult()}>
                  {t('settings.migration.clearResult', 'Dismiss')}
                </Button>
              </div>
              <span>
                +{activeResult.applied.added} {t('settings.migration.stat.add', 'new')} · ~
                {activeResult.applied.merged} {t('settings.migration.stat.merge', 'merge')}
                {activeResult.applied.keptBoth > 0
                  ? ` · ${activeResult.applied.keptBoth} ${t('settings.migration.batchKeepBoth', 'kept both')}`
                  : ''}
              </span>
              {activeResult.backupDir ? (
                <span {...stylex.props(styles.mono)}>
                  {t('settings.migration.backupSaved', 'Backup saved at')}: {activeResult.backupDir}
                </span>
              ) : null}
            </div>
          ) : null}

          {/* 4. Collapsed Advanced Options & Isolated Paths */}
          <div {...stylex.props(styles.disclosureShell)}>
            <button
              type="button"
              data-migration-advanced-toggle="true"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((open) => !open)}
              {...stylex.props(styles.disclosureToggle)}
            >
              <span {...stylex.props(styles.disclosureLeft)}>
                {advancedOpen ? (
                  <ChevronDown {...stylex.props(styles.iconSmall)} aria-hidden="true" />
                ) : (
                  <ChevronRight {...stylex.props(styles.iconSmall)} aria-hidden="true" />
                )}
                <span>{t('settings.migration.advancedToggle', 'Advanced options & data paths')}</span>
              </span>
              <span {...stylex.props(styles.disclosureSummary)}>
                {t(
                  'settings.migration.advancedSummary',
                  'Isolated paths · Custom folder · Attachments'
                )}
              </span>
            </button>

            {advancedOpen ? (
              <div data-migration-advanced-panel="true" {...stylex.props(styles.disclosureBody)}>
                <CompactSection>
                  <CompactRow
                    label={t('settings.migration.includeFiles', 'Include attachments & local files')}
                    helper={t(
                      'settings.migration.includeFilesHelper',
                      'Also merge session attachments (chats/), workspace plugins, and host configs.'
                    )}
                  >
                    <Switch
                      checked={includeFiles}
                      disabled={scanning || executing}
                      onCheckedChange={(checked) => {
                        setIncludeFiles(checked);
                        setPlan(null);
                      }}
                    />
                  </CompactRow>
                  <CompactRow
                    label={t('settings.migration.source', 'Source directory')}
                    helper={sourceDir ? <span {...stylex.props(styles.mono)}>{sourceDir}</span> : null}
                    helperBlock
                  >
                    <div {...stylex.props(styles.inlineControls)}>
                      <select
                        aria-label={t('settings.migration.source', 'Source directory')}
                        data-migration-source-select="true"
                        value={sourceDir}
                        disabled={scanning || executing}
                        onChange={(e) => {
                          setSourceDir(e.target.value);
                          setPlan(null);
                        }}
                        {...stylex.props(styles.selectControl)}
                      >
                        {allInstallations.map((inst) => (
                          <option key={inst.id} value={inst.dataDir}>
                            {inst.label}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="small"
                        variant="ghost"
                        disabled={scanning || executing}
                        onClick={() => void pickDirectory('source')}
                      >
                        <FolderOpen {...stylex.props(styles.iconSmall)} />
                        {t('settings.migration.browse', 'Browse…')}
                      </Button>
                    </div>
                  </CompactRow>
                  <CompactRow
                    label={t('settings.migration.target', 'Target directory')}
                    helper={targetDir ? <span {...stylex.props(styles.mono)}>{targetDir}</span> : null}
                    helperBlock
                  >
                    <div {...stylex.props(styles.inlineControls)}>
                      <select
                        aria-label={t('settings.migration.target', 'Target directory')}
                        data-migration-target-select="true"
                        value={targetDir}
                        disabled={scanning || executing}
                        onChange={(e) => {
                          setTargetDir(e.target.value);
                          setPlan(null);
                        }}
                        {...stylex.props(styles.selectControl)}
                      >
                        {allInstallations.map((inst) => (
                          <option key={inst.id} value={inst.dataDir}>
                            {inst.label}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="small"
                        variant="ghost"
                        disabled={scanning || executing}
                        onClick={() => void pickDirectory('target')}
                      >
                        <FolderOpen {...stylex.props(styles.iconSmall)} />
                        {t('settings.migration.browse', 'Browse…')}
                      </Button>
                    </div>
                  </CompactRow>
                </CompactSection>

                <CompactSection
                  title={t('settings.migration.isolationSection', 'Isolated Data Paths')}
                  headerRight={
                    <Button
                      size="small"
                      variant="ghost"
                      disabled={loadingInfo}
                      onClick={() => void refreshInfo()}
                    >
                      <RefreshCw {...stylex.props(styles.iconSmall)} />
                      {t('settings.migration.refresh', 'Refresh')}
                    </Button>
                  }
                >
                  {(info?.installations ?? []).map((inst) => {
                    const isCurrent = Boolean(
                      info?.activeDataDir && inst.dataDir === info.activeDataDir
                    );
                    return (
                      <CompactRow
                        key={inst.id}
                        label={inst.label}
                        helper={<span {...stylex.props(styles.mono)}>{inst.dataDir}</span>}
                        helperBlock
                      >
                        {isCurrent ? (
                          <span {...stylex.props(styles.badge, styles.badgeSuccess)}>
                            {t('settings.migration.activeBadge', 'Active')} ·{' '}
                            {t('settings.migration.isolationBadge', 'Isolated')}
                          </span>
                        ) : inst.daemonRunning ? (
                          <span {...stylex.props(styles.badge, styles.badgeWarn)}>
                            {t('settings.migration.daemonRunningBadge', 'Running')} (PID{' '}
                            {inst.daemonPid})
                          </span>
                        ) : inst.exists ? (
                          <span {...stylex.props(styles.badge)}>
                            {t('settings.migration.detectedBadge', 'Detected')}
                          </span>
                        ) : (
                          <span {...stylex.props(styles.badge, styles.badgeMuted)}>
                            {t('settings.migration.notCreatedBadge', 'Not created')}
                          </span>
                        )}
                      </CompactRow>
                    );
                  })}
                </CompactSection>
              </div>
            ) : null}
          </div>

          {/* 5. Quiet attribution caption */}
          <p data-lodynest-attribution="true" {...stylex.props(styles.footerAttribution)}>
            {t(
              'settings.migration.footerAttribution',
              'Isolated storage & lossless Lody ⇄ LodyNest migration developed by LodyNest'
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
