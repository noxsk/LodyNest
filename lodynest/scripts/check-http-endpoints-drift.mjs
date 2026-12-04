import fs from 'node:fs';
import path from 'node:path';
import { getGitCommitShort, resolveUpstreamLodyRoot } from './lib/upstream.mjs';

const lodyRoot = resolveUpstreamLodyRoot();
const commit = getGitCommitShort(lodyRoot);

/**
 * Verifies that critical upstream HTTP path contracts and single-origin
 * disambiguation assumptions still hold in the synced `Lody` checkout.
 */
const assertions = [
  {
    name: 'Loro Streams token endpoint',
    file: 'packages/shared/src/loro-streams-auth.ts',
    pattern: /\/api\/loro-streams\/token/,
  },
  {
    name: 'Durable Streams /ds/ data path',
    file: 'packages/shared/src/loro-streams-routing.ts',
    pattern: /\/ds\/\$\{encodeURIComponent\(input\.bucketId\)\}/,
  },
  {
    name: 'Server time sync endpoint',
    file: 'apps/cli/src/lib/command-runtime.ts',
    pattern: /\/api\/time/,
  },
  {
    name: 'Workspace session images & files prefix',
    file: 'packages/shared/src/session-image.ts',
    pattern: /WORKSPACE_API_PATH_PREFIX\s*=\s*'\/api\/workspaces'/,
  },
  {
    name: 'CLI raw /api/query validateCliToken path (single-origin disambiguation)',
    file: 'apps/cli/src/lib/auth.ts',
    pattern: /\/api\/query[\s\S]{0,200}deviceAuth:validateCliToken/,
  },
  {
    name: 'CLI raw /api/action associatePullRequestForCli path (single-origin disambiguation)',
    file: 'apps/cli/src/lib/cloud-pr-association.ts',
    pattern: /\/api\/action[\s\S]{0,200}github:associatePullRequestForCli/,
  },
  {
    name: 'E2EE machine pairing claim ingress endpoint',
    file: 'apps/cli/src/lib/cloud-cli-port.ts',
    pattern: /\/api\/e2ee\/machine-pairing\/claim/,
  },
  {
    name: 'CLI API key create endpoint',
    file: 'apps/cli/src/lib/auth.ts',
    pattern: /\/api\/cli\/api-key\/create/,
  },
  {
    name: 'CLI machine pairing exchange endpoint',
    file: 'apps/cli/src/lib/auth.ts',
    pattern: /\/api\/cli\/machine-pairing\/exchange/,
  },
  {
    name: 'CLI Vite build inline guard (LODY_CLI_INLINE_DEPLOY_ENV)',
    file: 'apps/cli/vite.config.ts',
    pattern: /LODY_CLI_INLINE_DEPLOY_ENV/,
  },
  {
    name: 'Frontend CloudPlatformProvider export',
    file: 'packages/components/src/providers/cloud-platform-provider.tsx',
    pattern: /export function CloudPlatformProvider/,
  },
  {
    name: 'E2EE host server-side admission exports',
    file: 'packages/e2ee-core/src/host/index.ts',
    pattern: /admitStreamsSnapshot[\s\S]*admitStreamsUpdateBatch/,
  },
];

let failed = 0;
for (const check of assertions) {
  const fullPath = path.join(lodyRoot, check.file);
  if (!fs.existsSync(fullPath)) {
    console.error(`[check:http-endpoints-drift] MISSING FILE: ${check.file} (${check.name})`);
    failed++;
    continue;
  }
  const content = fs.readFileSync(fullPath, 'utf8');
  if (!check.pattern.test(content)) {
    console.error(
      `[check:http-endpoints-drift] DRIFT DETECTED: "${check.name}" no longer matches in ${check.file}`
    );
    failed++;
  }
}

if (failed > 0) {
  console.error(
    `\n[check:http-endpoints-drift] FAILED with ${failed} contract drift(s) against Lody@${commit}.`
  );
  process.exit(1);
}

console.log(
  `[check:http-endpoints-drift] OK: Verified ${assertions.length} upstream HTTP & boundary contracts against Lody@${commit}.`
);
