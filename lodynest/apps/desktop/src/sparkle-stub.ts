/**
 * Safe no-op stub for `electron-sparkle-updater` inside LodyNest Desktop's
 * embedded Local Mode runtime (auto-updates are disabled in local mode, so
 * Sparkle.framework does not need to be bundled into LodyNest.app).
 */
export function loadSparkleBridge(): null {
  return null;
}
