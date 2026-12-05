import React, { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, useReducedMotion, type Variants } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import * as stylex from '@stylexjs/stylex';
import {
  control,
  corner,
  duration as sharedMotion,
  radius,
  space,
} from '@lody/ui/tokens/scales.stylex';
import { colors } from '@lody/ui/tokens/colors.stylex';
import { field } from '@lody/ui/field/field.tokens.stylex';
import { Button } from '@lody/ui/button';
import { Input } from '@lody/ui/input';
import { Field as UiField } from '@lody/ui/field';
import { PasswordInput } from '@lody/ui/password-input';
import { Spinner } from '@lody/ui/spinner';
import { themeColors } from '@/style/theme-colors.stylex';
import {
  themeFontSize,
  themeFontWeight,
  themeLineHeight,
  themeSpace,
} from '@/style/theme-scale.stylex';
import { LoginDitherVisual } from '@/components/login-dither-visual';
import { LoginExpandingRow } from '@/components/login-view-slot';
import { WindowDragStrip } from '@/ui/window-drag-region';
import { useAuthClient } from '@lody/components/providers/convex-provider';
import { setLoginHintCookie } from '@lody/components/lib/login-hint-cookie';
import { isSafeAuthRedirect } from '@lody/components/lib/auth-redirect';
import {
  getAppOriginForUrlParsing,
  getAppWindowSearchParams,
  replaceAppWindowLocation,
} from '@lody/components/lib/app-location';
import {
  buildElectronRedirectUrl,
  redirectToElectronDeepLink,
} from '@lody/components/lib/electron-oauth';
import { getDesktopBridge, type DesktopConnectionState } from './desktop-bridge';
import { ensureLodyNestI18nOverlay } from './lodynest-i18n';

ensureLodyNestI18nOverlay();

type AuthMode = 'sign-in' | 'sign-up';

export type LoginPageProps = {
  replaceLocation?: (path: string) => void;
  isElectronRenderer?: boolean;
};

const ENTRANCE_EASE = [0.22, 1, 0.36, 1] as const;
const ENTRANCE_STAGGER: Variants = {
  hidden: {},
  shown: { transition: { staggerChildren: 0.07, delayChildren: 0.15 } },
};
const ENTRANCE_ITEM: Variants = {
  hidden: { opacity: 0, y: 10 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.5, ease: ENTRANCE_EASE } },
};

function resolvePostLoginTarget(): string {
  const params = getAppWindowSearchParams();
  const redirect = params.get('redirect');
  const safe = isSafeAuthRedirect(redirect, {
    appOrigin: getAppOriginForUrlParsing(),
    forbiddenSamePathname: '/login',
  });
  return safe ?? '/';
}

/**
 * Native-fidelity self-hosted LoginPage matching upstream `Lody/packages/components/src/components/login-page.tsx`:
 * - Uses the exact same `@lody/ui` controls, StyleX tokens, `LoginDitherVisual`, `WindowDragStrip`,
 *   and `LoginExpandingRow` motion language so it is visually indistinguishable from upstream Lody.
 * - Replaces third-party OAuth buttons with direct Email + Password (+ private invite code on sign-up).
 * - Deeply embeds quiet server/local-mode switching in the existing footer seam when hosted in Desktop.
 */
export function LoginPage({ replaceLocation = replaceAppWindowLocation }: LoginPageProps = {}) {
  const { t } = useTranslation();
  const authClient = useAuthClient();
  const prefersReducedMotion = useReducedMotion();
  const taglineRef = useRef<HTMLParagraphElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<AuthMode>('sign-in');
  const [name, setName] = useState('');
  const [email, setEmail] = useState(() => getAppWindowSearchParams().get('email') ?? '');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>('');

  // Optional Desktop inline connection switch (lives quietly inside the existing footer row)
  const desktopBridge = getDesktopBridge();
  const [desktopState, setDesktopState] = useState<DesktopConnectionState | null>(null);
  const [desktopStateResolved, setDesktopStateResolved] = useState<boolean>(() => !desktopBridge);
  const [connectionDrawerOpen, setConnectionDrawerOpen] = useState(false);
  const [bootstrapUri, setBootstrapUri] = useState('');
  const [serverName, setServerName] = useState('');
  const [connectingServer, setConnectingServer] = useState(false);

  useEffect(() => {
    if (!desktopBridge) {
      setDesktopStateResolved(true);
      return;
    }
    let cancelled = false;
    void desktopBridge
      .getState()
      .then((state) => {
        if (!cancelled) {
          setDesktopState(state);
          setDesktopStateResolved(true);
        }
      })
      .catch(() => {
        if (!cancelled) setDesktopStateResolved(true);
      });
    return () => {
      cancelled = true;
    };
  }, [desktopBridge]);

  const searchParams = getAppWindowSearchParams();
  const isElectronHandoff = searchParams.get('client_id') === 'electron';
  const isSignUp = mode === 'sign-up';
  const isDesktopResolving = Boolean(desktopBridge && !desktopStateResolved);
  const isDesktopUnconnected = Boolean(
    desktopBridge && desktopStateResolved && (!desktopState || desktopState.mode === 'local')
  );
  const entranceInitial = prefersReducedMotion ? false : 'hidden';

  const completePostAuthNavigation = useCallback(async () => {
    setLoginHintCookie(true);
    if (isElectronHandoff) {
      const electronClient = (
        authClient as unknown as {
          electron?: {
            transferUser?: (opts?: unknown) => Promise<{
              data?: { electron_authorization_code?: string };
              error?: { message?: string };
            }>;
          };
        }
      ).electron;
      if (electronClient?.transferUser) {
        const res = await electronClient.transferUser({
          fetchOptions: {
            query: Object.fromEntries(searchParams.entries()),
          },
        });
        const code = res?.data?.electron_authorization_code;
        if (code) {
          const deepLink = buildElectronRedirectUrl({
            code,
            state: searchParams.get('state') ?? undefined,
          });
          redirectToElectronDeepLink(deepLink);
          return;
        }
      }
    }
    replaceLocation(resolvePostLoginTarget());
  }, [authClient, isElectronHandoff, replaceLocation, searchParams]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (mode === 'sign-in') {
        const result = await authClient.signIn.email({
          email: email.trim(),
          password,
          rememberMe: true,
        });
        if (result?.error) {
          setError(result.error.message || t('login.loginFailed', 'Sign in failed.'));
          return;
        }
        await completePostAuthNavigation();
      } else {
        const result = await authClient.signUp.email({
          name: name.trim() || email.split('@')[0] || 'User',
          email: email.trim(),
          password,
          fetchOptions: inviteCode.trim()
            ? { headers: { 'x-lodynest-invite-code': inviteCode.trim() } }
            : undefined,
        });
        if (result?.error) {
          setError(result.error.message || t('login.signUpFailed', 'Registration failed.'));
          return;
        }
        await completePostAuthNavigation();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleConnectNewServer = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!desktopBridge || !bootstrapUri.trim()) return;
    setError('');
    setConnectingServer(true);
    try {
      const profile = await desktopBridge.connectBootstrap({
        uri: bootstrapUri.trim(),
        name: serverName.trim() || undefined,
      });
      await desktopBridge.switchMode({ mode: 'cloud', profileId: profile.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setConnectingServer(false);
    }
  };

  const handleSelectSavedServer = async (profileId: string) => {
    if (!desktopBridge) return;
    setError('');
    setConnectingServer(true);
    try {
      await desktopBridge.switchMode({ mode: 'cloud', profileId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setConnectingServer(false);
    }
  };

  const handleUseLocalMode = async () => {
    if (!desktopBridge) return;
    setError('');
    setConnectingServer(true);
    try {
      await desktopBridge.switchMode({ mode: 'local' });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setConnectingServer(false);
    }
  };

  const canUseLocalMode = Boolean(desktopBridge && desktopState?.localRuntimeAvailable);

  const headerTitle = isDesktopUnconnected
    ? t('login.connectServerTitle', 'Connect to LodyNest')
    : isSignUp
      ? t('login.createAccountTitle', 'Create your account')
      : t('login.emailViewTitle', 'Sign in with email');
  const headerDescription = isDesktopUnconnected
    ? t(
        'login.connectServerDescription',
        'Paste your server bootstrap URI to connect and sign in to your self-hosted LodyNest hub.'
      )
    : isSignUp
      ? t('login.createAccountDescription', 'Use your email, password, and server invite code.')
      : t('login.emailViewDescription', 'Use your email address and password to continue.');
  const submitLabel = isSignUp
    ? t('login.createAccountSubmit', 'Create account')
    : t('login.signInSubmit', 'Sign in');

  const currentOriginLabel =
    typeof window !== 'undefined' && window.location.origin !== 'null'
      ? window.location.host
      : desktopState?.activeOrigin ?? '';

  return (
    <div {...stylex.props(styles.page)}>
      <WindowDragStrip />
      <section {...stylex.props(styles.visual)}>
        <LoginDitherVisual keepClearRef={taglineRef} />
      </section>

      <motion.main
        initial={entranceInitial}
        animate="shown"
        variants={ENTRANCE_STAGGER}
        {...stylex.props(styles.panel)}
      >
        <motion.div variants={ENTRANCE_ITEM} {...stylex.props(styles.body)}>
          {isDesktopResolving ? (
            <div {...stylex.props(styles.resolvingState)}>
              <Spinner diameter="calc(var(--spacing) * 4)" />
              <span>{t('common.loading', 'Loading…')}</span>
            </div>
          ) : (
            <div {...stylex.props(styles.scene)}>
              <div {...stylex.props(styles.header)}>
                <LoginExpandingRow
                  open
                  reducedMotion={!!prefersReducedMotion}
                  contentKey={`${headerTitle}:${headerDescription}`}
                >
                  <h1 id="login-title" {...stylex.props(styles.title)}>
                    {headerTitle}
                  </h1>
                  <p {...stylex.props(styles.description)}>{headerDescription}</p>
                </LoginExpandingRow>
              </div>

              {error ? (
                <p id="login-form-error" role="alert" {...stylex.props(styles.errorCard)}>
                  {error}
                </p>
              ) : null}

              {isDesktopUnconnected ? (
                <>
                  {desktopState && desktopState.profiles.length > 0 ? (
                    <div {...stylex.props(styles.savedServers)}>
                      <p {...stylex.props(styles.savedServersLabel)}>
                        {t('login.savedServers', 'Saved servers')}
                      </p>
                      {desktopState.profiles.map((profile) => {
                        let hostLabel = profile.publicOrigin;
                        try {
                          hostLabel = new URL(profile.publicOrigin).host;
                        } catch {
                          // Keep raw origin string if URL parsing fails
                        }
                        return (
                          <Button
                            key={profile.id}
                            type="button"
                            variant="secondary"
                            width="100%"
                            height="calc(var(--spacing) * 10)"
                            disabled={connectingServer}
                            onClick={() => void handleSelectSavedServer(profile.id)}
                          >
                            <span {...stylex.props(styles.savedServerRow)}>
                              <span {...stylex.props(styles.savedServerName)}>{profile.name}</span>
                              <span {...stylex.props(styles.savedServerHost)}>{hostLabel}</span>
                            </span>
                          </Button>
                        );
                      })}
                    </div>
                  ) : null}

                  <form
                    onSubmit={(event) => void handleConnectNewServer(event)}
                    aria-labelledby="login-title"
                    aria-describedby={error ? 'login-form-error' : undefined}
                    aria-busy={connectingServer}
                  >
                    <div {...stylex.props(styles.fields)}>
                      <div {...stylex.props(styles.emailField)}>
                        <UiField.Label
                          htmlFor="desktop-bootstrap-uri"
                          className={stylex.props(styles.authFieldLabel).className}
                        >
                          {t('login.bootstrapUriLabel', 'Server bootstrap URI')}
                        </UiField.Label>
                        <Input
                          id="desktop-bootstrap-uri"
                          autoComplete="off"
                          autoFocus
                          value={bootstrapUri}
                          required
                          disabled={connectingServer}
                          onChange={(e) => {
                            setBootstrapUri(e.target.value);
                            setError('');
                          }}
                          placeholder="lodynest://v1?url=https://…&ca=…"
                          controlHeight="calc(var(--spacing) * 10)"
                        />
                      </div>

                      <div {...stylex.props(styles.passwordField)}>
                        <UiField.Label
                          htmlFor="desktop-server-name"
                          className={stylex.props(styles.authFieldLabel).className}
                        >
                          {t('login.serverNameLabel', 'Server name (optional)')}
                        </UiField.Label>
                        <Input
                          id="desktop-server-name"
                          autoComplete="off"
                          value={serverName}
                          disabled={connectingServer}
                          onChange={(e) => {
                            setServerName(e.target.value);
                            setError('');
                          }}
                          placeholder={t('login.serverNamePlaceholder', 'Homelab')}
                          controlHeight="calc(var(--spacing) * 10)"
                        />
                      </div>

                      <Button
                        type="submit"
                        aria-label={t('login.connectServerSubmit', 'Connect server')}
                        height="calc(var(--spacing) * 10)"
                        width="100%"
                        className={stylex.props(styles.emailSubmitSpacing).className}
                        disabled={connectingServer || !bootstrapUri.trim()}
                      >
                        {connectingServer ? (
                          <>
                            <Spinner
                              diameter="calc(var(--spacing) * 4)"
                              className={stylex.props(styles.pendingSpinnerSpacing).className}
                            />
                            {t('common.connecting', 'Connecting…')}
                          </>
                        ) : (
                          <span aria-hidden="true" {...stylex.props(styles.submitContent)}>
                            {t('login.connectServerSubmit', 'Connect server')}
                            <ArrowRight {...stylex.props(styles.submitArrow)} strokeWidth={1.75} />
                          </span>
                        )}
                      </Button>

                      {canUseLocalMode ? (
                        <Button
                          type="button"
                          variant="secondary"
                          height="calc(var(--spacing) * 10)"
                          width="100%"
                          className={stylex.props(styles.localModeButtonSpacing).className}
                          disabled={connectingServer}
                          onClick={() => void handleUseLocalMode()}
                        >
                          {t('login.useLocalMode', 'Continue in Local Mode (No Server)')}
                        </Button>
                      ) : null}
                    </div>
                  </form>

                  <div {...stylex.props(styles.legal)}>
                    <p {...stylex.props(styles.legalNote)}>
                      {t('login.connectServerHintPrefix', 'Run')}{' '}
                      <code {...stylex.props(styles.inlineCode)}>lodynest server init</code>{' '}
                      {canUseLocalMode
                        ? t(
                            'login.connectServerHintLocalSuffix',
                            'on your server to print a bootstrap URI, or continue in Local Mode to work offline without a server.'
                          )
                        : t(
                            'login.connectServerHintSuffix',
                            'on your server to print a bootstrap URI.'
                          )}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <form
                    onSubmit={(event) => void handleSubmit(event)}
                    aria-labelledby="login-title"
                    aria-describedby={error ? 'login-form-error' : undefined}
                    aria-busy={submitting}
                  >
                    <div {...stylex.props(styles.fields)}>
                      <LoginExpandingRow open={isSignUp} reducedMotion={!!prefersReducedMotion}>
                        <div {...stylex.props(styles.nameField)}>
                          <UiField.Label
                            htmlFor="email-auth-name"
                            className={stylex.props(styles.authFieldLabel).className}
                          >
                            {t('login.nameLabel', 'Name')}
                          </UiField.Label>
                          <Input
                            id="email-auth-name"
                            autoComplete="name"
                            value={name}
                            required={isSignUp}
                            disabled={submitting || !isSignUp}
                            onChange={(e) => {
                              setName(e.target.value);
                              setError('');
                            }}
                            placeholder={t('login.namePlaceholder', 'Jane Doe')}
                            controlHeight="calc(var(--spacing) * 10)"
                          />
                        </div>
                      </LoginExpandingRow>

                      <div {...stylex.props(styles.emailField)}>
                        <UiField.Label
                          htmlFor="email-auth-email"
                          className={stylex.props(styles.authFieldLabel).className}
                        >
                          {t('login.emailLabel', 'Email address')}
                        </UiField.Label>
                        <Input
                          ref={emailInputRef}
                          id="email-auth-email"
                          type="email"
                          autoComplete="email"
                          value={email}
                          required
                          disabled={submitting}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            setError('');
                          }}
                          placeholder={t('login.emailPlaceholder', 'you@example.com')}
                          controlHeight="calc(var(--spacing) * 10)"
                        />
                      </div>

                      <div {...stylex.props(styles.passwordField)}>
                        <div {...stylex.props(styles.passwordHead)}>
                          <UiField.Label
                            htmlFor="email-auth-password"
                            className={stylex.props(styles.authFieldLabel).className}
                          >
                            {t('login.passwordLabel', 'Password')}
                          </UiField.Label>
                        </div>
                        <PasswordInput
                          id="email-auth-password"
                          autoComplete={isSignUp ? 'new-password' : 'current-password'}
                          value={password}
                          required
                          disabled={submitting}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            setError('');
                          }}
                          placeholder={
                            isSignUp
                              ? t('login.passwordSignUpPlaceholder', 'At least 8 characters')
                              : t('login.passwordPlaceholder', 'At least 8 characters')
                          }
                          controlHeight="calc(var(--spacing) * 10)"
                          labels={{
                            show: t('login.showPassword', 'Show password'),
                            hide: t('login.hidePassword', 'Hide password'),
                          }}
                        />
                      </div>

                      <LoginExpandingRow open={isSignUp} reducedMotion={!!prefersReducedMotion}>
                        <div {...stylex.props(styles.nameField)}>
                          <UiField.Label
                            htmlFor="email-auth-invite"
                            className={stylex.props(styles.authFieldLabel).className}
                          >
                            {t('login.inviteCodeLabel', 'Invite code')}
                          </UiField.Label>
                          <Input
                            id="email-auth-invite"
                            autoComplete="off"
                            value={inviteCode}
                            required={isSignUp}
                            disabled={submitting || !isSignUp}
                            onChange={(e) => {
                              setInviteCode(e.target.value);
                              setError('');
                            }}
                            placeholder="ln_inv_…"
                            controlHeight="calc(var(--spacing) * 10)"
                          />
                        </div>
                      </LoginExpandingRow>

                      <Button
                        type="submit"
                        aria-label={submitLabel}
                        height="calc(var(--spacing) * 10)"
                        width="100%"
                        className={stylex.props(styles.emailSubmitSpacing).className}
                        disabled={submitting}
                      >
                        {submitting ? (
                          <>
                            <Spinner
                              diameter="calc(var(--spacing) * 4)"
                              className={stylex.props(styles.pendingSpinnerSpacing).className}
                            />
                            {submitLabel}
                          </>
                        ) : (
                          <span aria-hidden="true" {...stylex.props(styles.submitContent)}>
                            {submitLabel}
                            <ArrowRight {...stylex.props(styles.submitArrow)} strokeWidth={1.75} />
                          </span>
                        )}
                      </Button>
                    </div>

                    <div {...stylex.props(styles.emailFooter)}>
                      {isSignUp ? (
                        <>
                          {t('login.haveAccountPrompt', 'Already have an account?')}{' '}
                          <button
                            type="button"
                            onClick={() => {
                              setError('');
                              setMode('sign-in');
                            }}
                            disabled={submitting}
                            {...stylex.props(styles.linkButton)}
                          >
                            {t('login.emailSignInTab', 'Sign in')}
                          </button>
                        </>
                      ) : (
                        <>
                          {t('login.noAccountPrompt', "Don't have an account?")}{' '}
                          <button
                            type="button"
                            onClick={() => {
                              setError('');
                              setMode('sign-up');
                            }}
                            disabled={submitting}
                            {...stylex.props(styles.linkButton)}
                          >
                            {t('login.emailSignUpTab', 'Create account')}
                          </button>
                        </>
                      )}
                    </div>
                  </form>

                  {/* Quiet footer seam matching upstream legal block: carries server host, CA trust link,
                      and (when inside Desktop) an unobtrusive inline mode/server switcher with zero extra chrome. */}
                  <div {...stylex.props(styles.legal)}>
                    <div {...stylex.props(styles.footerLine)}>
                      <span>{currentOriginLabel}</span>
                      <span aria-hidden="true">·</span>
                      <a href="/bootstrap" {...stylex.props(styles.legalLink)}>
                        {t('login.caBootstrapLink', 'Certificate & CLI')}
                      </a>
                      {desktopBridge ? (
                        <>
                          {canUseLocalMode ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <button
                                type="button"
                                onClick={() => void handleUseLocalMode()}
                                {...stylex.props(styles.legalButton)}
                              >
                                {t('login.localModeShort', 'Local mode')}
                              </button>
                            </>
                          ) : null}
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => setConnectionDrawerOpen((open) => !open)}
                            {...stylex.props(styles.legalButton)}
                          >
                            {connectionDrawerOpen
                              ? t('common.close', 'Close')
                              : t('login.switchServer', 'Switch server')}
                          </button>
                        </>
                      ) : null}
                    </div>

                    {desktopBridge ? (
                      <LoginExpandingRow
                        open={connectionDrawerOpen}
                        reducedMotion={!!prefersReducedMotion}
                      >
                        <div {...stylex.props(styles.inlineSwitcher)}>
                          <div {...stylex.props(styles.inlineSwitcherActions)}>
                            <button
                              type="button"
                              onClick={() => void handleUseLocalMode()}
                              {...stylex.props(styles.legalLink)}
                            >
                              {canUseLocalMode
                                ? t('login.useLocalModeShort', 'Local Mode (No Server)')
                                : t('login.disconnectServer', 'Disconnect server')}
                            </button>
                            {desktopState?.profiles
                              .filter((p) => p.id !== desktopState.activeProfileId)
                              .map((profile) => (
                                <button
                                  key={profile.id}
                                  type="button"
                                  onClick={() =>
                                    void desktopBridge.switchMode({
                                      mode: 'cloud',
                                      profileId: profile.id,
                                    })
                                  }
                                  {...stylex.props(styles.legalLink)}
                                >
                                  {profile.name}
                                </button>
                              ))}
                          </div>
                          <div {...stylex.props(styles.inlineConnectRow)}>
                            <Input
                              value={bootstrapUri}
                              disabled={connectingServer}
                              onChange={(e) => setBootstrapUri(e.target.value)}
                              placeholder="lodynest://v1?url=…&ca=…"
                              controlHeight="calc(var(--spacing) * 8)"
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              size="small"
                              disabled={connectingServer || !bootstrapUri.trim()}
                              onClick={() => void handleConnectNewServer()}
                            >
                              {connectingServer
                                ? t('common.connecting', 'Connecting…')
                                : t('common.connect', 'Connect')}
                            </Button>
                          </div>
                        </div>
                      </LoginExpandingRow>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          )}
        </motion.div>
      </motion.main>
    </div>
  );
}

const NARROW = '@media (max-width: 860px)';
const NARROW_SHORT = '@media (max-width: 860px) and (max-height: 600px)';
const DARK = '@media (prefers-color-scheme: dark)';
const REDUCED_MOTION = '@media (prefers-reduced-motion: reduce)';
const SAFE_TOP = 'max(12px, env(safe-area-inset-top))';
const SAFE_BOTTOM = 'max(12px, env(safe-area-inset-bottom), var(--native-keyboard-height, 0px))';

const styles = stylex.create({
  authFieldLabel: {
    [field.labelSize]: 'var(--text-xs)',
    [field.labelLeading]: 'var(--text-xs--line-height)',
    [field.labelWeight]: 'var(--font-weight-medium)',
  },
  pendingSpinnerSpacing: { marginRight: 'calc(var(--spacing) * 2)' },
  emailSubmitSpacing: { marginTop: 'calc(var(--spacing) * 1)' },
  localModeButtonSpacing: { marginTop: 'calc(var(--spacing) * 2.5)' },
  submitContent: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: themeSpace[1.5],
  },
  submitArrow: { width: '15px', height: '15px' },
  page: {
    boxSizing: 'border-box',
    display: 'grid',
    gridTemplateColumns: { default: 'minmax(0, 1fr) minmax(360px, 440px)', [NARROW]: '1fr' },
    gridTemplateRows: { default: '1fr', [NARROW]: 'auto minmax(0, 1fr)' },
    width: '100%',
    height: { default: '100vh', '@supports (height: 100dvh)': '100dvh' },
    paddingTop: SAFE_TOP,
    paddingBottom: SAFE_BOTTOM,
    paddingInline: '12px',
    backgroundColor: colors.background,
    color: colors.label,
  },
  visual: {
    position: 'relative',
    display: { default: 'block', [NARROW_SHORT]: 'none' },
    gridRow: { default: 'auto', [NARROW]: '1' },
    minWidth: 0,
    height: { default: 'auto', [NARROW]: 'clamp(200px, 42svh, 360px)' },
    overflow: 'hidden',
    borderRadius: radius.large,
    cornerShape: corner.shape,
    backgroundColor: `color-mix(in oklab, ${colors.label} 5%, ${colors.background})`,
    color: {
      default: colors.label,
      [DARK]: `color-mix(in oklab, ${colors.label} 88%, black)`,
    },
    transitionProperty: { default: 'none', [NARROW]: 'height, opacity', [REDUCED_MOTION]: 'none' },
    transitionDuration: sharedMotion.slow,
    transitionTimingFunction: 'cubic-bezier(0.4, 0, 0.2, 1)',
  },
  panel: {
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gridRow: { default: 'auto', [NARROW]: '2' },
    minHeight: 0,
    overflowY: 'auto',
    paddingTop: { default: '28px', [NARROW]: '24px' },
    paddingBottom: { default: '36px', [NARROW]: '12px' },
    paddingInlineStart: { default: '52px', [NARROW]: '20px' },
    paddingInlineEnd: { default: '40px', [NARROW]: '20px' },
  },
  body: {
    marginTop: 'auto',
    width: '100%',
    maxWidth: { default: '360px', [NARROW]: 'none' },
  },
  scene: { display: 'flex', flexDirection: 'column', gap: space[6] },
  header: { display: 'flex', flexDirection: 'column', alignItems: 'start' },
  fields: { display: 'flex', flexDirection: 'column' },
  nameField: { display: 'grid', gap: space[1.5], paddingBottom: space[3] },
  emailField: { display: 'grid', gap: space[1.5], marginBottom: space[3] },
  passwordField: { display: 'grid', gap: space[1.5], marginBottom: space[3] },
  passwordHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  title: {
    margin: 0,
    fontSize: '28px',
    lineHeight: 1.2,
    fontWeight: 600,
    letterSpacing: '-0.025em',
    color: colors.label,
  },
  description: {
    margin: 0,
    marginTop: space[2],
    fontSize: '14px',
    lineHeight: 1.5,
    color: colors.secondaryLabel,
  },
  errorCard: {
    margin: 0,
    paddingBlock: space[2],
    paddingInline: space[3],
    borderRadius: radius.medium,
    backgroundColor: `color-mix(in oklab, ${colors.destructive} 12%, transparent)`,
    color: colors.destructive,
    fontSize: themeFontSize.xs,
    lineHeight: themeLineHeight.xs,
  },
  emailFooter: {
    marginTop: space[4],
    textAlign: 'center',
    fontSize: themeFontSize.xs,
    lineHeight: themeLineHeight.xs,
    color: themeColors.mutedForeground,
  },
  linkButton: {
    borderWidth: 0,
    padding: 0,
    backgroundColor: 'transparent',
    cursor: 'pointer',
    fontWeight: themeFontWeight.medium,
    color: themeColors.foreground,
    textUnderlineOffset: '4px',
    textDecorationLine: { default: 'none', ':hover': 'underline' },
    opacity: { default: 1, ':disabled': control.disabledOpacity },
  },
  legal: {
    margin: 0,
    paddingTop: '16px',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: colors.separator,
    fontSize: '11px',
    lineHeight: 1.6,
    color: colors.tertiaryLabel,
  },
  footerLine: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space[1.5],
  },
  legalLink: {
    borderWidth: 0,
    padding: 0,
    backgroundColor: 'transparent',
    cursor: 'pointer',
    font: 'inherit',
    color: { default: colors.secondaryLabel, ':hover': colors.label },
    textDecoration: 'underline',
    textUnderlineOffset: '3px',
  },
  legalButton: {
    borderWidth: 0,
    padding: 0,
    backgroundColor: 'transparent',
    cursor: 'pointer',
    font: 'inherit',
    color: { default: colors.secondaryLabel, ':hover': colors.label },
    textDecoration: 'underline',
    textUnderlineOffset: '3px',
  },
  inlineSwitcher: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[2],
    paddingTop: space[3],
  },
  inlineSwitcherActions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space[3],
  },
  inlineConnectRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    gap: space[2],
    alignItems: 'center',
  },
  resolvingState: {
    display: 'flex',
    alignItems: 'center',
    gap: space[2],
    fontSize: '14px',
    color: colors.secondaryLabel,
  },
  savedServers: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[2],
  },
  savedServersLabel: {
    margin: 0,
    fontSize: themeFontSize.xs,
    lineHeight: themeLineHeight.xs,
    fontWeight: themeFontWeight.medium,
    color: colors.secondaryLabel,
  },
  savedServerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    gap: space[2],
  },
  savedServerName: {
    fontWeight: themeFontWeight.medium,
    color: colors.label,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  savedServerHost: {
    fontSize: themeFontSize.xs,
    color: colors.secondaryLabel,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  legalNote: {
    margin: 0,
  },
  inlineCode: {
    fontFamily: 'var(--font-mono, ui-monospace, monospace)',
    fontSize: '11px',
    color: colors.secondaryLabel,
  },
});
