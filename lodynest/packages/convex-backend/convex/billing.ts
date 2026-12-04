import { action, query } from './_generated/server';
import { v } from 'convex/values';

// --- CloudApi `billing` namespace (21 public functions — unlimited self-hosted entitlement) ---

const UNLIMITED_ENTITLEMENT = {
  planTier: 'enterprise' as const,
  effectivePlanTier: 'enterprise' as const,
  entitlementSource: 'enterprise' as const,
  promotionalEntitlementEndsAt: null,
  checkoutPending: false,
};

export const createBillingPortalSession = action({
  args: {
    workspaceId: v.string(),
    returnUrl: v.optional(v.string()),
    returnTarget: v.optional(v.union(v.literal('web'), v.literal('desktop'))),
    flow: v.optional(v.union(v.literal('payment_method_update'), v.literal('billing_details'))),
  },
  handler: async () => ({ url: '' }),
});

export const createCheckoutSession = action({
  args: {
    workspaceId: v.string(),
    interval: v.union(v.literal('month'), v.literal('year')),
    successUrl: v.optional(v.string()),
    cancelUrl: v.optional(v.string()),
    referralCode: v.optional(v.string()),
  },
  handler: async () => ({ url: '' }),
});

export const createPaidWorkspaceCheckout = action({
  args: {
    name: v.string(),
    slug: v.string(),
    interval: v.union(v.literal('month'), v.literal('year')),
    successUrl: v.optional(v.string()),
    cancelUrl: v.optional(v.string()),
    referralCode: v.optional(v.string()),
  },
  handler: async (_ctx, args) => ({
    workspaceId: args.slug,
    workspaceSlug: args.slug,
    url: null,
    existing: false,
  }),
});

export const getBillingOverview = query({
  args: { workspaceId: v.string(), policyRefreshKey: v.optional(v.number()) },
  handler: async () => null,
});

export const getMyNewWorkspacePricing = query({
  args: { policyRefreshKey: v.optional(v.number()) },
  handler: async () => null,
});

export const getMyPaidWorkspacePlanTiers = query({
  args: {},
  handler: async () => [],
});

export const getWorkspaceBillingEntitlement = query({
  args: { workspaceId: v.string() },
  handler: async () => UNLIMITED_ENTITLEMENT,
});

export const getWorkspaceCreationAvailability = query({
  args: {},
  handler: async () => ({
    canCreateFree: true,
    current: 0,
    limit: 9999,
    pendingWorkspace: null,
  }),
});

export const getWorkspaceMemberLimitState = query({
  args: { workspaceId: v.string() },
  handler: async () => ({
    memberLimit: null,
    canInvite: true,
    isPaid: true,
    memberCount: 1,
    pendingInvitationCount: 0,
  }),
});

export const getWorkspaceSeatInvitePreview = query({
  args: {
    workspaceId: v.string(),
    requestedSeats: v.optional(v.number()),
    policyRefreshKey: v.optional(v.number()),
  },
  handler: async () => null,
});

export const listDeletedWorkspaceBillingAccounts = query({
  args: {},
  handler: async () => [],
});

export const listBillingInvoices = action({
  args: { workspaceId: v.string() },
  handler: async () => ({ invoices: [], upcoming: null }),
});

export const purchaseWorkspaceMemberSeat = action({
  args: { workspaceId: v.string() },
  handler: async () => ({ status: 'ready' as const }),
});

export const getBillingInvoice = action({
  args: { workspaceId: v.string(), invoiceId: v.string() },
  handler: async () => {
    throw new Error('Billing invoices are disabled in self-hosted mode');
  },
});

export const cancelPendingSeatInvoice = action({
  args: { workspaceId: v.string(), invoiceId: v.string() },
  handler: async () => ({ status: 'canceled' as const }),
});

export const previewSubscriptionIntervalChange = action({
  args: {
    workspaceId: v.string(),
    interval: v.union(v.literal('month'), v.literal('year')),
  },
  handler: async () => null,
});

export const reconcileWorkspaceCheckout = action({
  args: { workspaceId: v.string() },
  handler: async () => ({ status: 'none' as const }),
});

export const redeemStripePromotionCode = action({
  args: {
    workspaceId: v.string(),
    code: v.string(),
    successUrl: v.optional(v.string()),
    cancelUrl: v.optional(v.string()),
  },
  handler: async () => ({ status: 'invalid_code' as const }),
});

export const setSubscriptionCancelAtPeriodEnd = action({
  args: { workspaceId: v.string(), cancel: v.boolean() },
  handler: async (_ctx, args) => ({
    cancelAtPeriodEnd: args.cancel,
    currentPeriodEnd: null,
  }),
});

export const getSubscriptionPaymentStatus = action({
  args: { workspaceId: v.string() },
  handler: async () => ({
    billingInterval: 'month' as const,
    effectiveAt: null,
    payment: { status: 'settled' as const },
  }),
});

export const setSubscriptionInterval = action({
  args: {
    workspaceId: v.string(),
    interval: v.union(v.literal('month'), v.literal('year')),
    quoteId: v.optional(v.string()),
  },
  handler: async (_ctx, args) => ({
    billingInterval: args.interval,
    effectiveAt: null,
    payment: { status: 'settled' as const },
  }),
});
