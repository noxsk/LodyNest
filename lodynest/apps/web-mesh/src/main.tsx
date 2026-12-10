import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'jotai';
import { RouterProvider } from '@tanstack/react-router';
import { createRouter } from '@lody/components/router';
import '@lody/components/style/index.css';
import { jotaiStore } from '@lody/components/lib';
import { configureLoroWasmBudget } from '@lody/shared/loro-wasm-budget';
import {
  detectBrowserLanguage,
  fallbackLanguage,
  initI18n,
  readStoredLanguagePreference,
} from '@lody/components/i18n';
import { languageAtom } from '@lody/components/atoms/settings';
import { installClientLog } from '@lody/components/lib/client-log';
import { installResizeObserverLoopErrorHandler } from '@lody/components/lib/resize-observer';
import { ErrorBoundary } from '@/components/error-boundary';
import { ensureLodyNestI18nOverlay } from '../../web/src/lodynest-i18n';
import {
  getMeshWebBridgeClient,
  type BridgeConnectionState,
} from './ws-bridge-client';
import { useActiveMeshWorkspaceRoute } from './mesh-web-platform-provider';
import { logoutLodyNestWeb, webMeshAuthClient } from './web-mesh-auth-stub';

// Mark this runtime as LodyNest Web Mesh while strictly keeping `window.__LODY_ELECTRON__` unset
// so Desktop-only Electron controls stay hidden (matching official Lody Web UX).
(window as unknown as { __LODYNEST_WEB_MESH__?: boolean }).__LODYNEST_WEB_MESH__ = true;

// Upstream `avatar-cache.ts` uses `fetch(url, { credentials: 'omit' })` for external avatar URLs.
// Because LodyNest Web protects `/assets/*` and `/web/v1/resource/*` behind our HttpOnly session
// cookie, promote `credentials: 'omit'` to `'same-origin'` strictly for same-origin bundled assets
// and session-scoped resource URLs (never for third-party/cross-origin URLs).
if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (init?.credentials === 'omit') {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      try {
        const parsed = new URL(rawUrl, window.location.origin);
        if (
          parsed.origin === window.location.origin &&
          (parsed.pathname.startsWith('/assets/') || parsed.pathname.startsWith('/web/v1/resource/'))
        ) {
          return nativeFetch(input, { ...init, credentials: 'same-origin' });
        }
      } catch {
        // Leave malformed URLs untouched
      }
    }
    return nativeFetch(input, init);
  };
}

const stopDiagnostics = installClientLog();
import.meta.hot?.dispose(stopDiagnostics);
installResizeObserverLoopErrorHandler();
configureLoroWasmBudget();

function WebMeshOverlayBanner() {
  const [bridgeState, setBridgeState] = useState<BridgeConnectionState>(() =>
    getMeshWebBridgeClient().getState()
  );
  const activeRoute = useActiveMeshWorkspaceRoute();

  useEffect(() => getMeshWebBridgeClient().onStateChange(setBridgeState), []);

  const showOfflineReplica = Boolean(activeRoute && !activeRoute.cliOnline && activeRoute.replicaAvailable);
  const showReconnecting = bridgeState === 'reconnecting';
  if (!showOfflineReplica && !showReconnecting) return null;

  return (
    <div
      style={{
        position: 'fixed',
        bottom: 12,
        right: 12,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 12px',
        borderRadius: 10,
        fontSize: 12,
        lineHeight: 1.4,
        background: 'rgba(17, 24, 39, 0.92)',
        color: '#f8fafc',
        border: '1px solid rgba(148, 163, 184, 0.25)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.28)',
      }}
    >
      <span>
        {showReconnecting
          ? 'Reconnecting to LodyNest Mesh bridge...'
          : `${activeRoute?.hostDeviceName ?? 'Peer'} is offline — viewing read-only replica`}
      </span>
      <button
        type="button"
        onClick={() => void logoutLodyNestWeb()}
        style={{
          background: 'rgba(255,255,255,0.12)',
          color: '#fff',
          border: 'none',
          borderRadius: 6,
          padding: '3px 8px',
          fontSize: 11,
          cursor: 'pointer',
        }}
      >
        Sign out
      </button>
    </div>
  );
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element.');
}

async function boot(): Promise<void> {
  const bridge = getMeshWebBridgeClient();
  bridge.start();

  const storedLanguage = readStoredLanguagePreference();
  const detectedLanguage = storedLanguage ?? detectBrowserLanguage();
  const language = detectedLanguage ?? fallbackLanguage;
  await initI18n(language);
  ensureLodyNestI18nOverlay(language);
  if (!storedLanguage && detectedLanguage) {
    jotaiStore.set(languageAtom, detectedLanguage);
  }

  const router = createRouter({
    authClient: webMeshAuthClient,
  });

  const root = createRoot(rootElement!);
  let retired = false;
  const retire = () => {
    if (retired) return;
    retired = true;
    window.removeEventListener('pagehide', onPageHide);
    try {
      root.unmount();
    } finally {
      bridge.dispose();
    }
  };
  const onPageHide = (event: PageTransitionEvent) => {
    if (!event.persisted) retire();
  };
  window.addEventListener('pagehide', onPageHide);
  import.meta.hot?.dispose(retire);

  root.render(
    <ErrorBoundary name="LodyNestWebMeshRoot" variant="page" showErrorDetails>
      <Provider store={jotaiStore}>
        <RouterProvider router={router} />
        <WebMeshOverlayBanner />
      </Provider>
    </ErrorBoundary>
  );
}

void boot();
