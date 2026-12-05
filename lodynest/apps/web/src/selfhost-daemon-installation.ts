/**
 * Zero-upstream-edit replacement for `Lody/packages/components/src/lib/daemon-installation.ts`.
 *
 * Ensures remote machine pairing & CLI onboarding commands in LodyNest always
 * reference `lodynest` and the user's own self-hosted LodyNest hub rather than
 * hardcoding official `https://api.lody.ai/install.sh`.
 */

const shQuote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const psQuote = (value: string) => "'" + value.replaceAll("'", "''") + "'";

export const LODYNEST_SERVER_QUICKSTART_COMMAND =
  'lodynest server init --public-ip <YOUR_SERVER_IP_OR_DOMAIN>\nlodynest server start';

export function shouldShowLodyNestLocalInterconnectGuide(input: {
  isLocalPlatform: boolean;
  createError?: string | null;
}): boolean {
  return input.isLocalPlatform;
}

export function buildDaemonInstallCommands(
  options: {
    auth?: string;
    channel?: string;
    baseUrl?: string;
  } = {}
): { command: string; windowsCommand: string } {
  if (options.auth !== undefined && (!options.auth || /[\x00-\x1f\x7f]/.test(options.auth))) {
    throw new Error('Invalid machine pairing credential');
  }

  if (options.auth) {
    return {
      command: `lodynest cloud pair --token ${shQuote(options.auth)} && lodynest start`,
      windowsCommand: `lodynest cloud pair --token ${psQuote(options.auth)}; lodynest start`,
    };
  }

  return {
    command: `lodynest cloud connect '<lodynest://v1?...>' && lodynest start`,
    windowsCommand: `lodynest cloud connect '<lodynest://v1?...>'; lodynest start`,
  };
}
