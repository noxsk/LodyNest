import type { CaFingerprint } from '../../pki/src/index.ts';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderBootstrapHtml(options: {
  serverName: string;
  publicOrigin: string;
  tailscaleOrigin?: string;
  caFingerprint: CaFingerprint;
  bootstrapUri: string;
}): string {
  const name = escapeHtml(options.serverName);
  const origin = escapeHtml(options.publicOrigin);
  const tsOrigin = options.tailscaleOrigin ? escapeHtml(options.tailscaleOrigin) : null;
  const humanCode = escapeHtml(options.caFingerprint.humanCode);
  const fullHex = escapeHtml(options.caFingerprint.hex);
  const cliCommand = escapeHtml(`lodynest cloud connect "${options.bootstrapUri}"`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>LodyNest Trust Bootstrap — ${name}</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { margin: 0; padding: 32px 16px; background: #0f1115; color: #eceef2; display: flex; justify-content: center; }
    @media (prefers-color-scheme: light) { body { background: #f6f7f9; color: #14171f; } .card { background: #fff !important; border-color: #e2e5ec !important; } code, pre { background: #f0f2f6 !important; color: #14171f !important; } }
    .wrap { max-width: 720px; width: 100%; display: flex; flex-direction: column; gap: 20px; }
    .card { background: #171a21; border: 1px solid #262b36; border-radius: 14px; padding: 22px; }
    h1 { margin: 0 0 6px; font-size: 22px; }
    h2 { margin: 0 0 12px; font-size: 15px; opacity: 0.9; }
    p { margin: 6px 0; line-height: 1.55; opacity: 0.85; font-size: 14px; }
    .fp { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 18px; letter-spacing: 0.08em; padding: 14px; border-radius: 10px; background: #101318; text-align: center; word-break: break-all; }
    pre { margin: 10px 0 0; padding: 12px; border-radius: 10px; background: #101318; overflow-x: auto; font-size: 12px; line-height: 1.5; }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
    a.btn { display: inline-block; padding: 10px 16px; border-radius: 9px; text-decoration: none; font-weight: 600; font-size: 14px; background: #2d6cdf; color: #fff; }
    a.btn.secondary { background: #2c3342; }
    .meta { font-size: 12px; opacity: 0.7; word-break: break-all; }
  </style>
</head>
<body>
  <main class="wrap">
    <section class="card">
      <h1>LodyNest Server: ${name}</h1>
      <p>Public Entrypoint: <code>${origin}</code>${tsOrigin ? ` · Tailscale: <code>${tsOrigin}</code>` : ''}</p>
      <p>Before trusting this server's private Root CA, compare the SPKI fingerprint below with your server terminal (<code>lodynest server bootstrap</code>).</p>
      <div class="fp">${humanCode}</div>
      <p class="meta">Full SPKI SHA-256: ${fullHex}</p>
    </section>

    <section class="card">
      <h2>1. Browser / OS Certificate Trust (Zero Warning)</h2>
      <p>Install this server's private Root CA once on your device so Chrome, Safari, WebSockets, and future mobile clients trust <code>${origin}</code> natively.</p>
      <div class="actions">
        <a class="btn" href="/bootstrap/ca.mobileconfig">Download macOS / iOS Profile (.mobileconfig)</a>
        <a class="btn secondary" href="/bootstrap/ca.crt">Download Root CA (.crt)</a>
        <a class="btn secondary" href="/">Open LodyNest Web</a>
      </div>
    </section>

    <section class="card">
      <h2>2. Connect CLI / Development Machines</h2>
      <p>Run this command on any macOS / Linux / Windows machine to pin this Root CA automatically without weakening TLS:</p>
      <pre><code>${cliCommand}</code></pre>
    </section>
  </main>
</body>
</html>
`;
}
