import type { Paddle, EventEntity } from "@paddle/paddle-node-sdk";
import type { User } from "better-auth";

export interface PaddlePlan {
  name: string;
  priceId: string;
  annualPriceId?: string;
  limits?: Record<string, unknown>;
}

export interface SubscriptionRow {
  id: string;
  plan: string | null;
  referenceId: string;
  paddleCustomerId: string;
  paddleSubscriptionId: string;
  paddleTransactionId: string | null;
  status: string;
  priceId: string | null;
  quantity: number;
  periodStart: Date | null;
  periodEnd: Date | null;
  trialStart: Date | null;
  trialEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  scheduledChange: string | null;
  lastEventAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type ProrationBillingMode =
  | "prorated_immediately"
  | "prorated_next_billing_period"
  | "full_immediately"
  | "full_next_billing_period"
  | "do_not_bill";

export interface PlanChangeContext {
  /** The local row as it is before the change. */
  subscription: SubscriptionRow;
  /** The plan being moved to. */
  plan: PaddlePlan;
  /** The price being moved to: the plan's monthly or annual price. */
  priceId: string;
}

export type GrantReason = "active" | "trialing" | "resumed";
export type RevokeReason = "canceled" | "paused" | "past_due";

export interface AccessChangeContext {
  userId: string;
  subscription: Omit<SubscriptionRow, "id" | "createdAt" | "updatedAt">;
}

export interface PaddleOptions {
  paddleClient: Paddle;
  webhookSecret: string;
  /** Seller-built page hosting the checkout component. Relative paths resolve against the app origin. */
  checkoutPage: string;
  /** Query param carrying the transaction id. Default: "txn". */
  checkoutParam?: string;
  /** Default: true. */
  createCustomerOnSignUp?: boolean;
  getCustomerCreateParams?: (data: { user: User }) =>
    | Promise<{ name?: string; customData?: Record<string, unknown> }>
    | { name?: string; customData?: Record<string, unknown> };
  onCustomerCreate?: (data: { user: User; customerId: string }) => Promise<void> | void;
  subscription?: {
    enabled: boolean;
    plans: PaddlePlan[] | (() => Promise<PaddlePlan[]>);
    requireEmailVerification?: boolean;
    /** Let `checkout` start a subscription for a user who already has one. Default: false, so nobody is billed twice by accident. */
    allowMultipleSubscriptions?: boolean;
    /**
     * How plan changes are billed. Set here, never by the caller, so a user can't pick a mode that skips the charge.
     * A function decides per change. Default: "prorated_immediately".
     */
    prorationBillingMode?:
      | ProrationBillingMode
      | ((change: PlanChangeContext) => Promise<ProrationBillingMode> | ProrationBillingMode);
    onSubscriptionCreated?: (data: AccessChangeContext & { event: EventEntity }) => Promise<void> | void;
    onSubscriptionUpdated?: (data: AccessChangeContext & { event: EventEntity }) => Promise<void> | void;
    onSubscriptionCanceled?: (data: AccessChangeContext & { event: EventEntity }) => Promise<void> | void;
  };
  /** Revoke access when a subscription goes past_due. Default: false (dunning grace). */
  revokePastDue?: boolean;
  onGrantAccess?: (data: AccessChangeContext & { reason: GrantReason }) => Promise<void> | void;
  onRevokeAccess?: (data: AccessChangeContext & { reason: RevokeReason }) => Promise<void> | void;
  /** Catch-all for every verified webhook event. */
  onEvent?: (event: EventEntity) => Promise<void> | void;
}
