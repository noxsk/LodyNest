export {
  isAuthorizedTailscaleTargetHost,
  TailscalePreviewProxy,
  type PreviewTunnelEntry,
  type TailscalePreviewProxyOptions,
} from './preview-proxy.ts';
export {
  buildDerperProcessSpec,
  generateTailscaleDerpMapSnippet,
  type SelfHostedDerpOptions,
} from './derper.ts';
export {
  isIrohRelayEligible,
  syncTailscaleLeafCert,
  type CertSanSyncResult,
} from './cert-sync.ts';
