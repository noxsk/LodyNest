# LodyNest Subtree Rules (`lodynest/`)

`lodynest/` is the self-hosted cloud hub and client companion subtree inside the `LodyNest` fork of `Lody`.

## Core Invariants

1. **Zero Upstream Modifications**: Never modify Agent / ACP / MCP / Orchestration / Session execution or any upstream file outside `lodynest/` (`../apps/`, `../packages/`, `../scripts/`, `../package.json`, `../pnpm-workspace.yaml`, `../pnpm-lock.yaml`). All upstream `Lody` code at `..` is consumed strictly read-only so `git merge upstream/main` remains 100% conflict-free.
2. **100% Upstream Syncability**:
   - All backend endpoints and Convex functions must strictly match `../packages/cloud-api` and `../packages/shared`.
   - Every upstream `import.meta.env.VITE_*` variable must be accounted for in `packages/runtime-env-shim/src/constants.ts`.
   - Keep `lodynest/` completely independent of the root `../pnpm-workspace.yaml` and `../pnpm-lock.yaml`.
3. **Security & Zero-MITM Default**:
   - Never bypass TLS verification in production client code (`rejectUnauthorized: false` is permitted ONLY inside `@lodynest/pki`'s initial SPKI fingerprint-pinning handshake where the Root CA SPKI SHA-256 is verified in constant time against an out-of-band fingerprint).
   - Keep `ca.key` and `secrets.json` strictly `0600`.
   - Every public self-hosted `derper` must enforce `--verify-clients`.
4. **Repository Discipline**:
   - Commit messages must describe code changes objectively and must never include any AI / Agent / Model names or trailers.

## Verification Commands (run inside `lodynest/`)

- `npm run check:upstream-contracts` — Run all upstream drift guards against `..`.
- `npm test` — Run all package and desktop unit/integration tests via Node's native test runner.
