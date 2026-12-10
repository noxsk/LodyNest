import type { LodyAuthClient } from '@lody/components/lib/auth';

/**
 * Complete zero-network local auth client stub for `@lodynest/web-mesh`.
 *
 * Authentication is enforced at the HTTPS gateway (`__Host-lodynest_web_sid` cookie +
 * Password/Passkey Login Gate) before this SPA bundle is ever served. Upstream
 * components (e.g. `useWorkspaceMembers`, `useOrganization`, settings panels) still
 * invoke Better Auth hooks (`useSession`, `useActiveOrganization`, `useListOrganizations`)
 * unconditionally even in local platform mode, so this stub exposes the full expected
 * hook and action surface with stable object references and zero cloud network I/O.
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

const noopRefetchNull = async () => ({ data: null, error: null });
const noopRefetchEmptyList = async () => ({ data: [] as never[], error: null });
const unsupportedAuthAction = async () => ({
  data: null,
  error: { message: 'Not available in LodyNest Web' },
});

const EMPTY_SESSION_QUERY = Object.freeze({
  data: null,
  isPending: false,
  isRefetching: false,
  error: null,
  refetch: noopRefetchNull,
});

const EMPTY_ACTIVE_ORG_QUERY = Object.freeze({
  data: null,
  isPending: false,
  isRefetching: false,
  error: null,
  refetch: noopRefetchNull,
});

const EMPTY_ORG_LIST_QUERY = Object.freeze({
  data: [] as never[],
  isPending: false,
  isRefetching: false,
  error: null,
  refetch: noopRefetchEmptyList,
});

const EMPTY_SESSION_ATOM = {
  get: () => EMPTY_SESSION_QUERY,
  value: EMPTY_SESSION_QUERY,
  subscribe: () => () => {},
  listen: () => () => {},
};

export const webMeshAuthClient = {
  useSession: () => EMPTY_SESSION_QUERY,
  useActiveOrganization: () => EMPTY_ACTIVE_ORG_QUERY,
  useListOrganizations: () => EMPTY_ORG_LIST_QUERY,
  getSession: noopRefetchNull,
  updateSession: noopRefetchNull,
  listAccounts: noopRefetchEmptyList,
  updateUser: unsupportedAuthAction,
  changeEmail: unsupportedAuthAction,
  changePassword: unsupportedAuthAction,
  requestPasswordReset: unsupportedAuthAction,
  resetPassword: unsupportedAuthAction,
  deleteUser: unsupportedAuthAction,
  linkSocial: unsupportedAuthAction,
  signIn: {
    social: unsupportedAuthAction,
    email: unsupportedAuthAction,
  },
  signOut: async () => {
    await logoutLodyNestWeb();
    return { data: { success: true }, error: null };
  },
  organization: {
    list: noopRefetchEmptyList,
    setActive: noopRefetchNull,
    create: unsupportedAuthAction,
    update: unsupportedAuthAction,
    delete: unsupportedAuthAction,
    leave: unsupportedAuthAction,
    listInvitations: noopRefetchEmptyList,
    inviteMember: unsupportedAuthAction,
    cancelInvitation: unsupportedAuthAction,
    removeMember: unsupportedAuthAction,
    updateMemberRole: unsupportedAuthAction,
    acceptInvitation: unsupportedAuthAction,
    getInvitation: unsupportedAuthAction,
  },
  $store: {
    notify: () => {},
    atoms: {
      session: EMPTY_SESSION_ATOM,
    },
  },
} as unknown as LodyAuthClient;
