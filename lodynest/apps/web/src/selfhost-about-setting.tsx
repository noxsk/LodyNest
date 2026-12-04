import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as stylex from '@stylexjs/stylex';
import { colors } from '@lody/ui/tokens/colors.stylex';
import { space, text as uiText } from '@lody/ui/tokens/scales.stylex';
import { Button } from '@lody/ui/button';
import { Input } from '@lody/ui/input';
import { CompactLinkRow, CompactRow, CompactSection } from '@/components/settings/compact-layout';
import { settingContainerClass } from '@/components/settings';
import {
  AboutSettingsComponent as UpstreamAboutSettings,
  EarlyAccessSection,
} from '@lody-upstream/components/settings/about-setting';
import { getDesktopBridge, type DesktopConnectionState } from './desktop-bridge';

export { EarlyAccessSection };

const MONO = 'var(--font-mono, ui-monospace, monospace)';

const styles = stylex.create({
  wrapper: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[6],
  },
  mono: {
    fontSize: uiText.footnoteSize,
    fontFamily: MONO,
    color: colors.secondaryLabel,
  },
  connectRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    gap: space[2],
    width: '100%',
    alignItems: 'center',
  },
  errorText: {
    margin: 0,
    marginTop: space[1.5],
    fontSize: uiText.footnoteSize,
    color: colors.destructive,
  },
  profileActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space[1.5],
  },
});

/**
 * Native Settings -> About extension built purely with Lody's own `CompactSection` + `CompactRow`.
 * Visible in BOTH Local (serverless) mode and Cloud mode without adding any extra sidebar item,
 * banner, or jarring chrome.
 */
function LodyNestServerSection() {
  const { t } = useTranslation();
  const desktopBridge = getDesktopBridge();
  const [state, setState] = useState<DesktopConnectionState | null>(null);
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
    return () => {
      cancelled = true;
    };
  }, [desktopBridge]);

  // Regular browser session: show quiet single-origin server facts & CA bootstrap link inside About.
  if (!desktopBridge) {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return (
      <div className={settingContainerClass}>
        <CompactSection title={t('settings.about.cloudServer', 'Server')}>
          <CompactRow
            label={t('settings.about.currentOrigin', 'Endpoint')}
            helper={<span {...stylex.props(styles.mono)}>{origin}</span>}
          />
          <CompactLinkRow
            label={t('settings.about.trustAndCli', 'Certificate & CLI setup')}
            detail="/bootstrap"
            onClick={() => {
              if (typeof window !== 'undefined') window.open('/bootstrap', '_blank', 'noopener');
            }}
          />
        </CompactSection>
      </div>
    );
  }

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

  return (
    <div className={settingContainerClass}>
      <CompactSection title={t('settings.about.cloudServer', 'Server')}>
        <CompactRow
          label={t('settings.about.localMode', 'Local (no server)')}
          helper={t(
            'settings.about.localModeHelper',
            'Run LodyNest locally on this device without connecting to a cloud hub.'
          )}
        >
          <Button
            size="small"
            variant={isLocal ? 'secondary' : 'ghost'}
            disabled={busy || isLocal}
            onClick={() => void desktopBridge.switchMode({ mode: 'local' })}
          >
            {isLocal ? t('common.active', 'Active') : t('common.switch', 'Switch')}
          </Button>
        </CompactRow>

        {(state?.profiles ?? []).map((profile) => {
          const active = state?.mode === 'cloud' && state.activeProfileId === profile.id;
          return (
            <CompactRow
              key={profile.id}
              label={profile.name}
              helper={
                <span {...stylex.props(styles.mono)}>
                  {profile.publicOrigin} · {profile.caFingerprintHuman.slice(0, 19)}
                </span>
              }
            >
              <div {...stylex.props(styles.profileActions)}>
                <Button
                  size="small"
                  variant={active ? 'secondary' : 'ghost'}
                  disabled={busy || active}
                  onClick={() =>
                    void desktopBridge.switchMode({ mode: 'cloud', profileId: profile.id })
                  }
                >
                  {active ? t('common.active', 'Active') : t('common.switch', 'Switch')}
                </Button>
                {!active ? (
                  <Button
                    size="small"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void handleRemove(profile.id)}
                  >
                    {t('common.remove', 'Remove')}
                  </Button>
                ) : null}
              </div>
            </CompactRow>
          );
        })}

        {showAddForm ? (
          <CompactRow
            label={t('settings.about.connectServer', 'Connect server')}
            helper={
              <div>
                <div {...stylex.props(styles.connectRow)}>
                  <Input
                    value={uri}
                    disabled={busy}
                    onChange={(e) => setUri(e.target.value)}
                    placeholder="lodynest://v1?url=…&ca=…"
                    controlHeight="calc(var(--spacing) * 8)"
                  />
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={busy || !uri.trim()}
                    onClick={() => void handleConnect()}
                  >
                    {busy ? t('common.connecting', 'Connecting…') : t('common.connect', 'Connect')}
                  </Button>
                </div>
                <div style={{ marginTop: '8px', display: 'flex', gap: '8px', alignItems: 'center' }}>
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
                {error ? <p {...stylex.props(styles.errorText)}>{error}</p> : null}
              </div>
            }
            helperBlock
            alignTop
          />
        ) : (
          <CompactLinkRow
            label={t('settings.about.connectServer', 'Connect a LodyNest server')}
            to="open"
            onClick={() => setShowAddForm(true)}
          />
        )}
      </CompactSection>
    </div>
  );
}

export function AboutSettingsComponent() {
  return (
    <div {...stylex.props(styles.wrapper)}>
      <UpstreamAboutSettings />
      <LodyNestServerSection />
    </div>
  );
}
