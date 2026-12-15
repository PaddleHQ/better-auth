import { APIError, createAuthEndpoint } from "better-auth/api";
import { PADDLE_ERROR_CODES } from "../error-codes";
import { resolvePlans } from "../plans";
import type { PaddleOptions } from "../types";
import { reduceSubscriptionEvent, type PaddleSubscriptionPayload } from "../webhook/reducer";

export const webhook = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/webhook",
    {
      method: "POST",
      metadata: { isAction: false },
      cloneRequest: true,
    },
    async (ctx) => {
      const signature = ctx.request?.headers.get("paddle-signature");
      const rawBody = await ctx.request?.text();
      if (!signature || !rawBody) {
        throw new APIError("UNAUTHORIZED", { message: "Missing Paddle signature", code: PADDLE_ERROR_CODES.MISSING_SIGNATURE });
      }

      let event: Awaited<ReturnType<typeof options.paddleClient.webhooks.unmarshal>>;
      try {
        event = await options.paddleClient.webhooks.unmarshal(rawBody, options.webhookSecret, signature);
      } catch {
        ctx.context.logger.warn("paddle: webhook signature verification failed");
        throw new APIError("UNAUTHORIZED", { message: "Invalid Paddle signature", code: PADDLE_ERROR_CODES.INVALID_SIGNATURE });
      }

      if (event.eventType.startsWith("subscription.")) {
        await handleSubscriptionEvent(ctx, options, event);
      }
      await options.onEvent?.(event);
      return ctx.json({ received: true });
    },
  );

async function handleSubscriptionEvent(
  ctx: { context: { adapter: any; logger: { error: (msg: string) => void } } },
  options: PaddleOptions,
  event: { eventType: string; occurredAt: string | Date; data: unknown },
  callbacksFired = false,
): Promise<void> {
  const adapter = ctx.context.adapter;
  const data = event.data as PaddleSubscriptionPayload;
  const plans = options.subscription ? await resolvePlans(options.subscription.plans) : [];
  const existing = await adapter.findOne({
    model: "subscription",
    where: [{ field: "paddleSubscriptionId", value: data.id }],
  });

  const result = reduceSubscriptionEvent({
    eventType: event.eventType,
    occurredAt: typeof event.occurredAt === "string" ? event.occurredAt : event.occurredAt.toISOString(),
    data,
    existing,
    plans,
    revokePastDue: options.revokePastDue ?? false,
  });
  if (result.action === "skip") return;
  if (result.action === "backfill") {
    // Only subscription.created carries a transaction id, so a row without one never saw that event.
    if (!callbacksFired && event.eventType === "subscription.created") {
      await options.subscription?.onSubscriptionCreated?.({
        userId: existing.referenceId,
        subscription: { ...existing, ...result.patch },
        event: event as any,
      });
    }
    await adapter.update({
      model: "subscription",
      where: [{ field: "paddleSubscriptionId", value: data.id }],
      update: { ...result.patch, updatedAt: new Date() },
    });
    return;
  }

  // custom_data.userId is not proof of ownership: anyone can open a checkout with the public
  // client token and set it. Only this plugin writes the customer link, so the owner comes from that.
  // A stored owner wins, so a row never moves between users without a grant or revoke.
  const referenceId: string | undefined = existing?.referenceId ?? (await findCustomerOwner(adapter, data.customerId));
  if (!referenceId) {
    ctx.context.logger.error(
      `paddle: no user is linked to customer ${data.customerId}; ignoring ${event.eventType} for ${data.id}`,
    );
    return;
  }
  const row = { ...result.row, referenceId };

  const callbackPayload = {
    userId: referenceId,
    subscription: row,
    event: event as any,
  };

  // Callbacks run BEFORE the row (and its lastEventAt watermark) is persisted.
  // If a callback throws, the 500 makes Paddle redeliver and the retry is NOT
  // treated as stale, so callbacks are at-least-once — implementers must make
  // them idempotent. Persisting first would make a failed callback unrecoverable.
  if (!callbacksFired) {
    if (event.eventType === "subscription.created") {
      await options.subscription?.onSubscriptionCreated?.(callbackPayload);
    } else if (event.eventType === "subscription.canceled") {
      await options.subscription?.onSubscriptionCanceled?.(callbackPayload);
    } else {
      await options.subscription?.onSubscriptionUpdated?.(callbackPayload);
    }
    if (result.access) {
      if ("grant" in result.access) {
        await options.onGrantAccess?.({ ...callbackPayload, reason: result.access.grant });
      } else {
        await options.onRevokeAccess?.({ ...callbackPayload, reason: result.access.revoke });
      }
    }
  }

  if (existing) {
    // Guarding on the watermark stops a parallel delivery's newer write being overwritten by this older event.
    const written = await adapter.update({
      model: "subscription",
      where: [
        { field: "paddleSubscriptionId", value: data.id },
        { field: "lastEventAt", operator: "lt", value: row.lastEventAt },
      ],
      update: { ...row, updatedAt: new Date() },
    });
    // A newer event landed first; re-reduce against it so this one is skipped or only backfills.
    if (!written) await handleSubscriptionEvent(ctx, options, event, true);
  } else {
    try {
      await adapter.create({
        model: "subscription",
        data: { ...row, createdAt: new Date(), updatedAt: new Date() },
      });
    } catch (error) {
      // Paddle sends created and activated together, so a parallel delivery can insert first.
      // Re-apply this event to that row; its callbacks already fired above.
      const winner = await adapter.findOne({
        model: "subscription",
        where: [{ field: "paddleSubscriptionId", value: data.id }],
      });
      if (!winner) throw error;
      await handleSubscriptionEvent(ctx, options, event, true);
    }
  }
}

async function findCustomerOwner(adapter: any, customerId: string): Promise<string | undefined> {
  const user = await adapter.findOne({
    model: "user",
    where: [{ field: "paddleCustomerId", value: customerId }],
  });
  return user?.id;
}
