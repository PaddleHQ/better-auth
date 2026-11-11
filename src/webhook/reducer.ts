import { planNameByPriceId } from "../plans";
import type { GrantReason, PaddlePlan, RevokeReason, SubscriptionRow } from "../types";

export interface PaddleSubscriptionPayload {
  id: string;
  customerId: string;
  status: string;
  customData?: Record<string, unknown> | null;
  items?: Array<{
    price?: { id?: string } | null;
    quantity?: number;
    trialDates?: { startsAt?: string | null; endsAt?: string | null } | null;
  }> | null;
  currentBillingPeriod?: { startsAt?: string | null; endsAt?: string | null } | null;
  scheduledChange?: { action?: string } | null;
  transactionId?: string | null;
}

export type UpsertRow = Omit<SubscriptionRow, "id" | "createdAt" | "updatedAt">;

export type ReducerResult =
  | { action: "skip"; reason: string }
  | { action: "backfill"; patch: Pick<UpsertRow, "paddleTransactionId"> }
  | { action: "upsert"; row: UpsertRow; access: { grant: GrantReason } | { revoke: RevokeReason } | null };

const GRANTED = new Set(["active", "trialing"]);

export function reduceSubscriptionEvent(args: {
  eventType: string;
  occurredAt: string;
  data: PaddleSubscriptionPayload;
  existing: (Pick<SubscriptionRow, "status" | "lastEventAt"> & { paddleTransactionId?: string | null }) | null;
  plans: PaddlePlan[];
  revokePastDue: boolean;
}): ReducerResult {
  const occurredAt = new Date(args.occurredAt);
  // Garbage occurredAt must never be applied nor persist an Invalid Date
  // watermark, so bail out before any comparison happens.
  if (Number.isNaN(occurredAt.getTime())) {
    return { action: "skip", reason: "invalid occurredAt" };
  }
  // >= (not >) so a redelivered event with an identical occurred_at is skipped,
  // keeping grant/revoke callbacks idempotent. Paddle's occurred_at carries
  // sub-second precision, so equal timestamps in practice mean redelivery.
  if (args.existing) {
    // Coerce first: some SQL adapters round-trip Date columns as ISO strings,
    // and comparing a string to a Date with `>=` would silently disable the guard.
    const last =
      args.existing.lastEventAt instanceof Date
        ? args.existing.lastEventAt
        : new Date(args.existing.lastEventAt as any);
    if (last >= occurredAt) {
      // Only subscription.created carries transaction_id, and it can land after
      // subscription.activated, so salvage the id without replaying the event.
      if (args.data.transactionId && !args.existing.paddleTransactionId) {
        return { action: "backfill", patch: { paddleTransactionId: args.data.transactionId } };
      }
      return { action: "skip", reason: "stale event" };
    }
  }

  const { data } = args;
  const customData = (data.customData ?? {}) as { userId?: string };
  const item = data.items?.[0];
  const priceId = item?.price?.id ?? null;
  // The price is what's billed. custom_data.plan is fixed at checkout, so it goes stale on a plan
  // change, and a checkout opened outside this plugin can set it to anything.
  const plan = priceId ? planNameByPriceId(args.plans, priceId) : null;

  const row: UpsertRow = {
    plan,
    // Contract: an empty referenceId means custom_data.userId was absent. The
    // webhook endpoint MUST resolve it (user lookup by paddleCustomerId) or skip
    // the event — an empty referenceId must never be persisted.
    referenceId: customData.userId ?? "",
    paddleCustomerId: data.customerId,
    paddleSubscriptionId: data.id,
    paddleTransactionId: data.transactionId ?? args.existing?.paddleTransactionId ?? null,
    status: data.status,
    priceId,
    quantity: item?.quantity ?? 1,
    periodStart: toDate(data.currentBillingPeriod?.startsAt),
    periodEnd: toDate(data.currentBillingPeriod?.endsAt),
    trialStart: toDate(item?.trialDates?.startsAt),
    trialEnd: toDate(item?.trialDates?.endsAt),
    cancelAtPeriodEnd: data.scheduledChange?.action === "cancel",
    scheduledChange: data.scheduledChange ? JSON.stringify(data.scheduledChange) : null,
    lastEventAt: occurredAt,
  };

  return { action: "upsert", row, access: accessChange(args.existing?.status ?? null, data.status, args.revokePastDue) };
}

function accessChange(
  previous: string | null,
  next: string,
  revokePastDue: boolean,
): { grant: GrantReason } | { revoke: RevokeReason } | null {
  if (previous === next) return null;
  if (GRANTED.has(next) && !GRANTED.has(previous ?? "")) {
    if (previous === "paused") return { grant: "resumed" };
    return { grant: next === "trialing" ? "trialing" : "active" };
  }
  // In the dunning grace period a past_due subscription still has access, so leaving it must revoke.
  const hadAccess = GRANTED.has(previous ?? "") || (previous === "past_due" && !revokePastDue);
  if (!GRANTED.has(next) && hadAccess) {
    if (next === "canceled") return { revoke: "canceled" };
    if (next === "paused") return { revoke: "paused" };
    if (next === "past_due") return revokePastDue ? { revoke: "past_due" } : null;
  }
  return null;
}

function toDate(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}
