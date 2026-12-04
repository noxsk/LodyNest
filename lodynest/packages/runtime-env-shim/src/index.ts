export {
  COMPILE_TIME_FIXED_VITE_VARS,
  KNOWN_UPSTREAM_VITE_VARS,
  OPTIONAL_OR_DISABLED_VITE_VARS,
  RUNTIME_ENV_GLOBAL_KEY,
  RUNTIME_SHIMMED_VITE_VARS,
  type RuntimeShimmedViteVar,
} from './constants.ts';
export {
  lodyRuntimeEnvShimPlugin,
  renderRuntimeEnvScript,
  transformRuntimeEnvCode,
  type MinimalVitePlugin,
  type RuntimeEnvScriptOptions,
  type RuntimeEnvShimPluginOptions,
} from './vite-plugin.ts';
