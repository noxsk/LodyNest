import type { LodyAuthClient } from '@lody/components/lib/auth';

/**
 * Minimal local auth client stub for `@lodynest/web-mesh`.
 *
 * Authentication is enforced at the HTTPS gateway (`__Host-lodynest_web_sid` cookie +
 * Password/Passkey Login Gate) before this SPA bundle is ever served. Calling `signOut()`
 * calls `/web/v1/auth/logout` with the CSRF header and returns to the Login Gate.
 */
export async function logoutLodyNestWeb(): Promise<void> {
  try {
    await fetch('/web/v1/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-LodyNest-Web': '1',
      },
      body: '{}',
    });
  } finally {
    window.location.replace('/');
  }
}

export const webMeshAuthClient = {
  useSession: () => ({ data: null, isPending: false, error: null }),
  getSession: async () => ({ data: null, error: null }),
  signOut: async () => {
    await logoutLodyNestWeb();
    return { data: { success: true }, error: null };
  },
} as unknown as LodyAuthClient;
