import { electronProxyClient } from '@better-auth/electron/proxy';
import { createLodyAuthClient } from '@lody/components/lib/auth';

/**
 * Single-origin Better Auth client for LodyNest Web:
 * - `disableCrossDomain: true` restores native same-origin HttpOnly cookies (`credentials: 'include'`)
 *   and mounts `sessionSignalPlugin()` instead of `crossDomainClient()` (`credentials: 'omit'`).
 * - Includes `electronProxyClient` so packaged Electron desktop apps can sign in via
 *   this self-hosted Web `/login` page with email+password and hand off via `lody://`.
 */
export const authClient = createLodyAuthClient({
  disableCrossDomain: true,
  additionalPlugins: [
    electronProxyClient({
      protocol: {
        scheme: 'lody',
      },
    }),
  ],
});
