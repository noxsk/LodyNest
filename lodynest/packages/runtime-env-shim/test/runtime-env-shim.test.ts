import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  lodyRuntimeEnvShimPlugin,
  renderRuntimeEnvScript,
  RUNTIME_ENV_GLOBAL_KEY,
  transformRuntimeEnvCode,
} from '../src/index.ts';

test('transforms module top-level and lazy VITE_* references without touching word-prefix collisions', () => {
  const source = `
    export const convexClient = import.meta.env.VITE_CONVEX_DEPLOY_URL
      ? new ConvexReactClient(import.meta.env.VITE_CONVEX_DEPLOY_URL)
      : null;
    const CLOUD_HTTP_PORT = {
      authBaseUrl: import.meta.env.VITE_CONVEX_SITE_URL || null,
      serverBaseUrl: import.meta.env.VITE_API_BASE_URL || null,
    };
    const platform = import.meta.env.VITE_LODY_PLATFORM;
    const api = import.meta.env.VITE_SERVER_URL;
    const unrelated = import.meta.env.VITE_SERVER_URL_CUSTOM;
  `;

  const transformed = transformRuntimeEnvCode(source);
  assert.ok(transformed !== null);
  assert.ok(
    transformed.includes('(globalThis.__LODY_RUNTIME_ENV__?.VITE_CONVEX_DEPLOY_URL)'),
    'rewrites VITE_CONVEX_DEPLOY_URL'
  );
  assert.ok(
    transformed.includes('(globalThis.__LODY_RUNTIME_ENV__?.VITE_CONVEX_SITE_URL)'),
    'rewrites VITE_CONVEX_SITE_URL'
  );
  assert.ok(
    transformed.includes('(globalThis.__LODY_RUNTIME_ENV__?.VITE_API_BASE_URL)'),
    'rewrites VITE_API_BASE_URL'
  );
  assert.ok(
    transformed.includes('const platform = "cloud";'),
    'fixes VITE_LODY_PLATFORM to "cloud" at compile time'
  );
  assert.ok(
    transformed.includes('const api = (globalThis.__LODY_RUNTIME_ENV__?.VITE_SERVER_URL);'),
    'rewrites VITE_SERVER_URL'
  );
  assert.ok(
    transformed.includes('const unrelated = import.meta.env.VITE_SERVER_URL_CUSTOM;'),
    'does not corrupt longer identifier sharing prefix'
  );
});

test('Vite plugin ignores non-JS/TS assets and returns undefined when no VITE_* matches', () => {
  const plugin = lodyRuntimeEnvShimPlugin();
  assert.equal(plugin.transform('body { color: red; }', 'style.css'), undefined);
  assert.equal(plugin.transform('export const x = 1;', 'foo.ts'), undefined);
  const res = plugin.transform('export const u = import.meta.env.VITE_SITE_URL;', 'bar.tsx');
  assert.ok(res && res.code.includes('globalThis.__LODY_RUNTIME_ENV__?.VITE_SITE_URL'));
});

test('renderRuntimeEnvScript executes cleanly in browser sandbox and freezes all single-origin endpoints', () => {
  const script = renderRuntimeEnvScript({
    loroStreamsWsEnabled: false,
    loroStreamsRpcLiveMode: 'sse',
  });

  const sandbox: Record<string, unknown> = {
    window: { location: { origin: 'https://203.0.113.10:8443' } },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(script, sandbox);

  const env = sandbox[RUNTIME_ENV_GLOBAL_KEY] as Record<string, string>;
  assert.ok(env);
  assert.equal(Object.isFrozen(env), true);
  assert.equal(env.VITE_LODY_PLATFORM, 'cloud');
  assert.equal(env.VITE_CONVEX_DEPLOY_URL, 'https://203.0.113.10:8443');
  assert.equal(env.VITE_CONVEX_SITE_URL, 'https://203.0.113.10:8443');
  assert.equal(env.VITE_SERVER_URL, 'https://203.0.113.10:8443');
  assert.equal(env.VITE_API_BASE_URL, 'https://203.0.113.10:8443');
  assert.equal(env.VITE_SITE_URL, 'https://203.0.113.10:8443');
  assert.equal(env.VITE_LORO_STREAMS_BASE_URL, 'https://203.0.113.10:8443');
  assert.equal(env.VITE_LORO_STREAMS_WS_ENABLED, '0');
  assert.equal(env.VITE_LORO_STREAMS_RPC_LIVE_MODE, 'sse');
});
