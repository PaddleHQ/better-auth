import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { z } from "zod";
import { getOrCreatePaddleCustomer } from "../customer";
import { withPaddleErrors } from "../paddle-error";
import type { PaddleOptions } from "../types";

export const portal = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/portal",
    {
      method: "POST",
      use: [sessionMiddleware],
      body: z.object({ subscriptionId: z.string().optional() }),
    },
    async (ctx) => {
      const customerId = await getOrCreatePaddleCustomer({
        options,
        adapter: ctx.context.adapter,
        user: ctx.context.session.user,
      });
      const session = await withPaddleErrors(() =>
        options.paddleClient.customerPortalSessions.create(
          customerId,
          ctx.body.subscriptionId ? [ctx.body.subscriptionId] : [],
        ),
      );
      const sub = session.urls.subscriptions?.find(
        (s: { id: string }) => s.id === ctx.body.subscriptionId,
      );
      return ctx.json({
        url: session.urls.general.overview,
        cancelUrl: ctx.body.subscriptionId ? sub?.cancelSubscription : undefined,
        updatePaymentMethodUrl: ctx.body.subscriptionId ? sub?.updateSubscriptionPaymentMethod : undefined,
      });
    },
  );
