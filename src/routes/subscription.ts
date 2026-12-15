import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { z } from "zod";
import { PADDLE_ERROR_CODES } from "../error-codes";
import { withPaddleErrors } from "../paddle-error";
import { resolvePlans, resolvePriceId } from "../plans";
import type { PaddleOptions, SubscriptionRow } from "../types";

async function findOwnedSubscription(
  ctx: { context: { adapter: any; session: { user: { id: string } } } },
  subscriptionId?: string,
): Promise<SubscriptionRow> {
  const userId = ctx.context.session.user.id;
  const rows: SubscriptionRow[] = await ctx.context.adapter.findMany({
    model: "subscription",
    where: [{ field: "referenceId", value: userId }],
  });
  if (subscriptionId) {
    const match = rows.find((r) => r.paddleSubscriptionId === subscriptionId);
    if (!match) {
      throw new APIError("NOT_FOUND", { message: "Subscription not found", code: PADDLE_ERROR_CODES.SUBSCRIPTION_NOT_FOUND });
    }
    return match;
  }
  const active = rows.filter((r) => r.status !== "canceled");
  if (active.length === 0) {
    throw new APIError("NOT_FOUND", { message: "Subscription not found", code: PADDLE_ERROR_CODES.SUBSCRIPTION_NOT_FOUND });
  }
  if (active.length > 1) {
    throw new APIError("BAD_REQUEST", {
      message: "Multiple active subscriptions found; pass subscriptionId",
      code: PADDLE_ERROR_CODES.MULTIPLE_SUBSCRIPTIONS,
    });
  }
  return active[0];
}

// A scheduled resume is excluded: clearing it would leave the subscription paused indefinitely.
const RESTORABLE_ACTIONS = new Set(["cancel", "pause"]);

// The local row only changes when a webhook lands, so a check right after another action must ask Paddle.
function fetchLiveSubscription(options: PaddleOptions, row: SubscriptionRow) {
  return withPaddleErrors(() => options.paddleClient.subscriptions.get(row.paddleSubscriptionId));
}

export const subscriptionList = (_options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/subscription/list",
    { method: "GET", use: [sessionMiddleware] },
    async (ctx) => {
      const rows = await ctx.context.adapter.findMany({
        model: "subscription",
        where: [{ field: "referenceId", value: ctx.context.session.user.id }],
      });
      return ctx.json(rows as SubscriptionRow[]);
    },
  );

export const subscriptionCancel = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/subscription/cancel",
    {
      method: "POST",
      use: [sessionMiddleware],
      body: z.object({
        subscriptionId: z.string().optional(),
        effectiveFrom: z.enum(["next_billing_period", "immediately"]).default("next_billing_period"),
      }),
    },
    async (ctx) => {
      const row = await findOwnedSubscription(ctx, ctx.body.subscriptionId);
      const result = await withPaddleErrors(() =>
        options.paddleClient.subscriptions.cancel(row.paddleSubscriptionId, {
          effectiveFrom: ctx.body.effectiveFrom,
        }),
      );
      return ctx.json({ subscriptionId: row.paddleSubscriptionId, status: result.status });
    },
  );

export const subscriptionRestore = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/subscription/restore",
    {
      method: "POST",
      use: [sessionMiddleware],
      body: z.object({ subscriptionId: z.string().optional() }),
    },
    async (ctx) => {
      const row = await findOwnedSubscription(ctx, ctx.body.subscriptionId);
      const live = await fetchLiveSubscription(options, row);
      const action = live.scheduledChange?.action;
      if (!action || !RESTORABLE_ACTIONS.has(action)) {
        throw new APIError("BAD_REQUEST", {
          message: "No scheduled cancellation or pause to restore",
          code: PADDLE_ERROR_CODES.NOTHING_TO_RESTORE,
        });
      }
      const result = await withPaddleErrors(() =>
        options.paddleClient.subscriptions.update(row.paddleSubscriptionId, {
          scheduledChange: null,
        }),
      );
      return ctx.json({ subscriptionId: row.paddleSubscriptionId, status: result.status });
    },
  );

export const subscriptionPause = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/subscription/pause",
    {
      method: "POST",
      use: [sessionMiddleware],
      body: z.object({
        subscriptionId: z.string().optional(),
        effectiveFrom: z.enum(["next_billing_period", "immediately"]).default("next_billing_period"),
      }),
    },
    async (ctx) => {
      const row = await findOwnedSubscription(ctx, ctx.body.subscriptionId);
      const result = await withPaddleErrors(() =>
        options.paddleClient.subscriptions.pause(row.paddleSubscriptionId, {
          effectiveFrom: ctx.body.effectiveFrom,
        }),
      );
      return ctx.json({ subscriptionId: row.paddleSubscriptionId, status: result.status });
    },
  );

export const subscriptionResume = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/subscription/resume",
    {
      method: "POST",
      use: [sessionMiddleware],
      body: z.object({
        subscriptionId: z.string().optional(),
        onResume: z.enum(["start_new_billing_period", "continue_existing_billing_period"]).optional(),
      }),
    },
    async (ctx) => {
      const row = await findOwnedSubscription(ctx, ctx.body.subscriptionId);
      const live = await fetchLiveSubscription(options, row);
      if (live.status !== "paused") {
        // A pause that is only scheduled is undone with restore, not resume.
        throw new APIError("BAD_REQUEST", { message: "Subscription is not paused", code: PADDLE_ERROR_CODES.NOT_PAUSED });
      }
      const result = await withPaddleErrors(() =>
        options.paddleClient.subscriptions.resume(row.paddleSubscriptionId, {
          effectiveFrom: "immediately",
          ...(ctx.body.onResume ? { onResume: ctx.body.onResume } : {}),
        }),
      );
      return ctx.json({ subscriptionId: row.paddleSubscriptionId, status: result.status });
    },
  );

const planChangeBody = z.object({
  subscriptionId: z.string().optional(),
  plan: z.string(),
  annual: z.boolean().optional(),
});

// Shared by update and preview so a preview always describes exactly the change update would make.
async function resolvePlanChange(
  ctx: Parameters<typeof findOwnedSubscription>[0] & { body: z.infer<typeof planChangeBody> },
  options: PaddleOptions,
) {
  if (!options.subscription?.enabled) {
    throw new APIError("BAD_REQUEST", {
      message: "Subscriptions are not enabled",
      code: PADDLE_ERROR_CODES.SUBSCRIPTIONS_NOT_ENABLED,
    });
  }
  const row = await findOwnedSubscription(ctx, ctx.body.subscriptionId);
  const plans = await resolvePlans(options.subscription.plans);
  const resolved = resolvePriceId(plans, ctx.body.plan, ctx.body.annual);
  if (!resolved) {
    throw new APIError("BAD_REQUEST", { message: `Unknown plan: ${ctx.body.plan}`, code: PADDLE_ERROR_CODES.UNKNOWN_PLAN });
  }
  // Never taken from the request: a caller choosing do_not_bill would upgrade without paying.
  const configured = options.subscription.prorationBillingMode ?? "prorated_immediately";
  const prorationBillingMode =
    typeof configured === "function"
      ? await configured({ subscription: row, plan: resolved.plan, priceId: resolved.priceId })
      : configured;
  return {
    row,
    request: {
      items: [{ priceId: resolved.priceId, quantity: row.quantity }],
      prorationBillingMode,
    },
  };
}

export const subscriptionUpdate = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/subscription/update",
    { method: "POST", use: [sessionMiddleware], body: planChangeBody },
    async (ctx) => {
      const { row, request } = await resolvePlanChange(ctx, options);
      const result = await withPaddleErrors(() =>
        options.paddleClient.subscriptions.update(row.paddleSubscriptionId, request),
      );
      return ctx.json({ subscriptionId: row.paddleSubscriptionId, status: result.status });
    },
  );

export interface SubscriptionPreviewResult {
  subscriptionId: string;
  currencyCode: string;
  /** Amounts are minor-unit strings, as Paddle returns them. Null when nothing is billed or credited now. */
  immediate: { action: "charge" | "credit"; amount: string } | null;
  next: { amount: string; billedAt: string | null } | null;
}

export const subscriptionPreview = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/subscription/preview",
    { method: "POST", use: [sessionMiddleware], body: planChangeBody },
    async (ctx) => {
      const { row, request } = await resolvePlanChange(ctx, options);
      const preview = await withPaddleErrors(() =>
        options.paddleClient.subscriptions.previewUpdate(row.paddleSubscriptionId, request),
      );
      const summary = preview.updateSummary?.result;
      // Paddle's summary nets credit against charge (tax included); next-period modes fold it into the next bill instead.
      const billedNow = request.prorationBillingMode.endsWith("_immediately");
      const immediate: SubscriptionPreviewResult["immediate"] = !billedNow
        ? null
        : summary
          ? { action: summary.action, amount: summary.amount }
          : preview.immediateTransaction
            ? { action: "charge", amount: preview.immediateTransaction.details.totals.grandTotal }
            : null;
      const result: SubscriptionPreviewResult = {
        subscriptionId: row.paddleSubscriptionId,
        currencyCode: preview.currencyCode,
        immediate,
        next: preview.nextTransaction
          ? { amount: preview.nextTransaction.details.totals.grandTotal, billedAt: preview.nextBilledAt }
          : null,
      };
      return ctx.json(result);
    },
  );
