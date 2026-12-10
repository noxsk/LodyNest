import type { CaFingerprint } from '../../pki/src/index.ts';

/**
 * Strict CSP applied to all LodyNest Web HTML documents (Login Gate + Main SPA).
 * Zero inline `<script>` tags are emitted so `'unsafe-inline'` is never needed in `script-src`.
 */
export function buildMeshWebCspHeader(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self' wss: blob:",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Lightweight Login Gate HTML (< 4 KB) returned to unauthenticated browsers.
 * Never loads or exposes the main application bundle until authentication succeeds.
 */
export function renderMeshWebLoginHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>LodyNest Web — Sign In</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="/web/v1/assets/login.css" />
</head>
<body>
  <main class="shell">
    <section class="card" aria-labelledby="title">
      <div class="brand">
        <div class="badge" aria-hidden="true">LN</div>
        <div>
          <h1 id="title">LodyNest Web</h1>
          <p class="subtitle" id="subtitle">Checking authentication options…</p>
        </div>
      </div>

      <div id="banner" class="banner hidden" role="alert"></div>
      <div id="hint" class="hint hidden"></div>

      <section id="enroll-section" class="stack hidden">
        <p class="note">You have a one-time Passkey enrollment link. Register your Passkey below to bind this device.</p>
        <label class="field">
          <span>Passkey label (optional)</span>
          <input id="enroll-label" type="text" maxlength="64" placeholder="e.g. MacBook Pro / iPhone" autocomplete="off" />
        </label>
        <button id="enroll-btn" type="button" class="btn primary">Register &amp; Verify Passkey</button>
      </section>

      <section id="passkey-section" class="stack hidden">
        <button id="passkey-btn" type="button" class="btn primary">Sign in with Passkey</button>
      </section>

      <div id="divider" class="divider hidden"><span>or use password</span></div>

      <form id="password-form" class="stack hidden" novalidate>
        <input type="text" name="username" autocomplete="username" value="lodynest-web" class="hidden" aria-hidden="true" tabindex="-1" readonly />
        <label class="field">
          <span>Web Access Password</span>
          <input id="password-input" type="password" autocomplete="current-password" required placeholder="Enter Web access password" />
        </label>
        <button id="password-btn" type="submit" class="btn secondary">Sign in with Password</button>
      </form>

      <footer class="footer">
        <a href="/bootstrap">HTTPS Certificate &amp; Root CA Trust</a>
        <span class="sep">·</span>
        <span>End-to-end encrypted Mesh</span>
      </footer>
    </section>
  </main>
  <script src="/web/v1/assets/login.js" defer></script>
</body>
</html>
`;
}

export function renderMeshWebLoginCss(): string {
  return `:root {
  color-scheme: light dark;
  --bg: #f5f5f7;
  --card: #ffffff;
  --fg: #1d1d1f;
  --muted: #6e6e73;
  --border: rgba(0, 0, 0, 0.1);
  --well: #f2f2f7;
  --accent: #0071e3;
  --accent-hover: #0077ed;
  --danger-bg: rgba(215, 0, 21, 0.08);
  --danger-fg: #c91c1c;
  --info-bg: rgba(0, 113, 227, 0.08);
  --info-fg: #0058b0;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111214;
    --card: #1a1b1f;
    --fg: #f5f5f7;
    --muted: #a1a1a6;
    --border: rgba(255, 255, 255, 0.1);
    --well: #23252b;
    --accent: #2997ff;
    --accent-hover: #4aa8ff;
    --danger-bg: rgba(255, 69, 58, 0.15);
    --danger-fg: #ff6961;
    --info-bg: rgba(41, 151, 255, 0.14);
    --info-fg: #64b5ff;
  }
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--fg);
}
.shell {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.card {
  width: 100%;
  max-width: 400px;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 28px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.12);
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 12px;
}
.badge {
  width: 40px;
  height: 40px;
  border-radius: 11px;
  background: var(--accent);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 15px;
  letter-spacing: 0.02em;
  flex-shrink: 0;
}
h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 600;
}
.subtitle {
  margin: 3px 0 0;
  font-size: 13px;
  color: var(--muted);
}
.stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  color: var(--muted);
}
.field input {
  width: 100%;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--well);
  color: var(--fg);
  font-size: 14px;
  outline: none;
}
.field input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(41, 151, 255, 0.2);
}
.btn {
  width: 100%;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid transparent;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s ease, background 0.15s ease;
}
.btn:disabled { opacity: 0.55; cursor: not-allowed; }
.btn.primary { background: var(--accent); color: #fff; }
.btn.primary:hover:not(:disabled) { background: var(--accent-hover); }
.btn.secondary { background: var(--well); color: var(--fg); border-color: var(--border); }
.btn.secondary:hover:not(:disabled) { opacity: 0.88; }
.divider {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--muted);
}
.divider::before, .divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--border);
}
.banner {
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  background: var(--danger-bg);
  color: var(--danger-fg);
  line-height: 1.45;
}
.hint {
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 12.5px;
  background: var(--info-bg);
  color: var(--info-fg);
  line-height: 1.45;
}
.note {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
  line-height: 1.45;
}
.footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--muted);
}
.footer a { color: var(--accent); text-decoration: none; }
.footer a:hover { text-decoration: underline; }
.hidden { display: none !important; }
`;
}

export function renderMeshWebLoginJs(): string {
  return `(function () {
  'use strict';

  var subtitle = document.getElementById('subtitle');
  var banner = document.getElementById('banner');
  var hint = document.getElementById('hint');
  var enrollSection = document.getElementById('enroll-section');
  var enrollLabel = document.getElementById('enroll-label');
  var enrollBtn = document.getElementById('enroll-btn');
  var passkeySection = document.getElementById('passkey-section');
  var passkeyBtn = document.getElementById('passkey-btn');
  var divider = document.getElementById('divider');
  var passwordForm = document.getElementById('password-form');
  var passwordInput = document.getElementById('password-input');
  var passwordBtn = document.getElementById('password-btn');

  var enrollToken = null;
  if (window.location.hash && window.location.hash.indexOf('enroll=') !== -1) {
    var params = new URLSearchParams(window.location.hash.slice(1));
    enrollToken = params.get('enroll');
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (_) {}
  }

  function showError(msg) {
    banner.textContent = msg;
    banner.classList.remove('hidden');
  }
  function clearError() {
    banner.textContent = '';
    banner.classList.add('hidden');
  }
  function showHint(msg) {
    hint.textContent = msg;
    hint.classList.remove('hidden');
  }

  function b64urlToBytes(str) {
    var pad = '='.repeat((4 - (str.length % 4)) % 4);
    var b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
    var bin = atob(b64);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function bytesToB64url(buf) {
    var bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
  }

  async function apiJson(path, body) {
    var res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: Object.assign(
        { 'X-LodyNest-Web': '1' },
        body === undefined ? {} : { 'Content-Type': 'application/json' }
      ),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    var data = {};
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) {
      throw new Error(data.message || data.error || ('Request failed (HTTP ' + res.status + ')'));
    }
    return data;
  }

  async function runAssertion(opts) {
    if (!window.PublicKeyCredential || !navigator.credentials) {
      throw new Error('This browser does not support WebAuthn Passkeys.');
    }
    var assertion = await navigator.credentials.get({
      publicKey: {
        challenge: b64urlToBytes(opts.challenge),
        rpId: opts.rpId,
        timeout: opts.timeout || 60000,
        userVerification: 'required',
        allowCredentials: (opts.allowCredentials || []).map(function (c) {
          return {
            type: 'public-key',
            id: b64urlToBytes(c.id),
            transports: c.transports,
          };
        }),
      },
    });
    if (!assertion) throw new Error('Passkey authentication cancelled.');
    return await apiJson('/web/v1/auth/passkey/login/verify', {
      challenge: opts.challenge,
      credentialId: bytesToB64url(assertion.rawId),
      clientDataJSON: bytesToB64url(assertion.response.clientDataJSON),
      authenticatorData: bytesToB64url(assertion.response.authenticatorData),
      signature: bytesToB64url(assertion.response.signature),
    });
  }

  async function handlePasskeyLogin() {
    clearError();
    passkeyBtn.disabled = true;
    try {
      var opts = await apiJson('/web/v1/auth/passkey/login/options', {});
      await runAssertion(opts);
      window.location.replace('/');
    } catch (err) {
      showError(err && err.message ? err.message : String(err));
      passkeyBtn.disabled = false;
    }
  }

  async function handlePasskeyEnroll() {
    clearError();
    enrollBtn.disabled = true;
    try {
      if (!window.PublicKeyCredential || !navigator.credentials) {
        throw new Error('This browser does not support Passkeys.');
      }
      var label = enrollLabel.value.trim();
      var opts = await apiJson('/web/v1/auth/passkey/enroll/options', {
        enrollToken: enrollToken,
        label: label || undefined,
      });
      var created = await navigator.credentials.create({
        publicKey: {
          challenge: b64urlToBytes(opts.challenge),
          rp: opts.rp,
          user: {
            id: b64urlToBytes(opts.user.id),
            name: opts.user.name,
            displayName: opts.user.displayName,
          },
          pubKeyCredParams: opts.pubKeyCredParams,
          timeout: opts.timeout || 60000,
          attestation: 'none',
          authenticatorSelection: opts.authenticatorSelection,
          excludeCredentials: (opts.excludeCredentials || []).map(function (c) {
            return { type: 'public-key', id: b64urlToBytes(c.id), transports: c.transports };
          }),
        },
      });
      if (!created) throw new Error('Passkey registration cancelled.');
      var transports = typeof created.response.getTransports === 'function'
        ? created.response.getTransports()
        : [];
      var reg = await apiJson('/web/v1/auth/passkey/enroll/verify', {
        challenge: opts.challenge,
        clientDataJSON: bytesToB64url(created.response.clientDataJSON),
        attestationObject: bytesToB64url(created.response.attestationObject),
        transports: transports,
        label: label || undefined,
      });
      if (reg.verifyAssertionOptions) {
        subtitle.textContent = 'Confirm your new Passkey to finish setup…';
        await runAssertion(reg.verifyAssertionOptions);
      }
      window.location.replace('/');
    } catch (err) {
      showError(err && err.message ? err.message : String(err));
      enrollBtn.disabled = false;
    }
  }

  async function handlePasswordLogin(evt) {
    evt.preventDefault();
    clearError();
    passwordBtn.disabled = true;
    try {
      await apiJson('/web/v1/auth/login/password', { password: passwordInput.value });
      window.location.replace('/');
    } catch (err) {
      showError(err && err.message ? err.message : String(err));
      passwordBtn.disabled = false;
    }
  }

  passkeyBtn.addEventListener('click', handlePasskeyLogin);
  enrollBtn.addEventListener('click', handlePasskeyEnroll);
  passwordForm.addEventListener('submit', handlePasswordLogin);

  apiJson('/web/v1/auth/status')
    .then(function (st) {
      if (enrollToken) {
        subtitle.textContent = 'Bind a Passkey to this LodyNest node';
        if (st.requestHostIsIp) {
          showError('Browser WebAuthn forbids registering Passkeys on raw IP addresses. Open this link via a domain/hostname (e.g. Tailscale MagicDNS or custom domain) with a trusted HTTPS certificate.');
        } else {
          enrollSection.classList.remove('hidden');
        }
        return;
      }

      var canPasskey = Boolean(st.hasPasskeys && st.passkeySupportedOnHost && window.PublicKeyCredential);
      var canPassword = Boolean(st.authMode !== 'passkey-only' && st.hasPassword);

      if (st.requestHostIsIp && (st.hasPasskeys || st.authMode === 'passkey-only')) {
        showHint('Passkey requires a hostname/domain (such as Tailscale MagicDNS or a custom domain) and trusted HTTPS certificate — raw IP addresses cannot use WebAuthn.');
      }

      if (canPasskey) {
        passkeySection.classList.remove('hidden');
      }
      if (canPasskey && canPassword) {
        divider.classList.remove('hidden');
      }
      if (canPassword) {
        passwordForm.classList.remove('hidden');
        if (!canPasskey) {
          passwordBtn.classList.remove('secondary');
          passwordBtn.classList.add('primary');
        }
      }

      if (st.authMode === 'passkey-only') {
        subtitle.textContent = 'Passkey authentication required';
        if (!canPasskey) {
          showError('This node enforces Passkey-only authentication. Open it via https://' + (st.passkeyRpId || '<hostname>') + ':' + (window.location.port || '8787') + ' with a trusted HTTPS certificate.');
        }
      } else if (canPasskey && canPassword) {
        subtitle.textContent = 'Sign in with Passkey or Web access password';
      } else if (canPassword) {
        subtitle.textContent = 'Sign in with your Web access password';
      } else {
        subtitle.textContent = 'Authentication not configured';
        showError('Web authentication is not configured yet. Configure a password or Passkey on the host device.');
      }
    })
    .catch(function (err) {
      subtitle.textContent = 'Connection error';
      showError(err && err.message ? err.message : 'Unable to reach LodyNest Web gateway.');
    });
})();
`;
}

/**
 * Controlled Root CA trust bootstrap page (only served when `webEnabled === true`).
 * Contains ZERO private workspace, session, or Mesh device metadata.
 */
export function renderMeshWebBootstrapHtml(input: {
  origin: string;
  caFingerprint: CaFingerprint;
  passkeyRpId?: string | null;
}): string {
  const safeOrigin = escapeHtml(input.origin);
  const safeBase32 = escapeHtml(input.caFingerprint.base32);
  const safeHex = escapeHtml(input.caFingerprint.hex);
  const rpHint = input.passkeyRpId
    ? `<p class="hint">Configured Passkey hostname: <code>${escapeHtml(input.passkeyRpId)}</code>. After trusting the Root CA below, visit <code>https://${escapeHtml(input.passkeyRpId)}</code> to register or sign in with Passkey.</p>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>LodyNest Web — HTTPS Certificate Trust</title>
  <link rel="stylesheet" href="/web/v1/assets/login.css" />
</head>
<body>
  <main class="shell">
    <section class="card">
      <div class="brand">
        <div class="badge" aria-hidden="true">CA</div>
        <div>
          <h1>Private Root CA Trust</h1>
          <p class="subtitle">${safeOrigin}</p>
        </div>
      </div>
      <p class="note">Install and trust this node's Private Root CA once so your browser accepts self-signed HTTPS, WebSocket (WSS), and Passkey (WebAuthn) without warnings.</p>
      <div class="hint">
        <strong>Root CA SPKI SHA-256 (verify out-of-band):</strong><br/>
        <code>${safeBase32}</code><br/>
        <small>Hex: <code>${safeHex.slice(0, 32)}…</code></small>
      </div>
      ${rpHint}
      <div class="stack">
        <a class="btn primary" style="text-align:center;text-decoration:none" href="/bootstrap/ca.crt" download="lodynest-mesh-ca.crt">Download Root CA (.crt — Windows / Linux / Android / macOS)</a>
        <a class="btn secondary" style="text-align:center;text-decoration:none" href="/bootstrap/lodynest.mobileconfig" download="lodynest-mesh-ca.mobileconfig">Download Apple Profile (.mobileconfig — iOS / macOS)</a>
      </div>
      <footer class="footer">
        <a href="/">Back to Sign In</a>
      </footer>
    </section>
  </main>
</body>
</html>
`;
}
