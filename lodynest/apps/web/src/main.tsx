import { Effect } from 'effect';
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
import { installClientLog } from '@lody/components/lib/client-log';
import { installResizeObserverLoopErrorHandler } from '@lody/components/lib/resize-observer';
import { convexClient } from '@lody/components/providers/convex-provider';
import { RecoveryAccountPage } from '@lody/components/components/settings/e2ee/recovery-host';
import { ErrorBoundary } from '@/components/error-boundary';
import type { E2eeRuntimeFactory, E2eeWorkspaceRuntime } from '@lody/platform';
import { authClient } from './auth';
import { webPersonalHost } from './e2ee/web-host';
import { WebRecoveryHostProvider } from './e2ee/web-recovery-host';

const stopDiagnostics = installClientLog();
import.meta.hot?.dispose(stopDiagnostics);
installResizeObserverLoopErrorHandler();
configureLoroWasmBudget();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element.');
}

async function boot(): Promise<void> {
  const language = readStoredLanguagePreference() ?? detectBrowserLanguage() ?? fallbackLanguage;
  await initI18n(language);

  const encryptedHost = webPersonalHost(convexClient, Effect.runPromise);
  let activeRuntime: E2eeWorkspaceRuntime | undefined;
  const createE2eeRuntime: E2eeRuntimeFactory = (input) => {
    const runtime = encryptedHost.createRuntime(input);
    if (runtime) activeRuntime = runtime;
    return runtime;
  };

  const router = createRouter({
    authClient,
    recoveryPage: RecoveryAccountPage,
    createE2eeRuntime,
    prepareE2eeCreation: encryptedHost.prepareCreation,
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
      void encryptedHost.close().catch(() => {});
    }
  };
  const onPageHide = (event: PageTransitionEvent) => {
    if (!event.persisted) retire();
  };
  window.addEventListener('pagehide', onPageHide);
  import.meta.hot?.dispose(retire);

  root.render(
    <ErrorBoundary name="LodyNestWebRoot" variant="page" showErrorDetails>
      <Provider store={jotaiStore}>
        <WebRecoveryHostProvider getRuntime={() => activeRuntime}>
          <RouterProvider router={router} />
        </WebRecoveryHostProvider>
      </Provider>
    </ErrorBoundary>
  );
}

void boot();
