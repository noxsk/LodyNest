import { query } from './_generated/server';

// --- CloudApi `nativeEngine` namespace (1 public function) ---

/**
 * Remote kill-switch for the native sync engine (`NativeEngineRemoteSwitch`).
 * Self-hosted deployments default to enabled (`disabled: false`) unless
 * explicitly disabled via `LODYNEST_NATIVE_ENGINE_DISABLED=true`.
 */
export const getSwitch = query({
  args: {},
  handler: async () => {
    const raw = process.env.LODYNEST_NATIVE_ENGINE_DISABLED?.trim().toLowerCase();
    return {
      disabled: raw === 'true' || raw === '1',
    };
  },
});
