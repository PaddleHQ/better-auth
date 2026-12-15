import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { z } from "zod";
import { buildCheckoutUrl } from "../checkout-url";
import { getOrCreatePaddleCustomer } from "../customer";
import { PADDLE_ERROR_CODES } from "../error-codes";
import { withPaddleErrors } from "../paddle-error";
import { resolvePlans, resolvePriceId } from "../plans";
import type { PaddleOptions } from "../types";

export const checkout = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/checkout",
    {
      method: "POST",
      use: [sessionMiddleware],
      body: z.object({
        plan: z.string(),
        annual: z.boolean().optional(),
        quantity: z.number().int().min(1).default(1),
        customData: z.record(z.string(), z.any()).optional(),
        disableRedirect: z.boolean().optional(),
      }),
    },
    async (ctx) => {
      if (!options.subscription?.enabled) {
        throw new APIError("BAD_REQUEST", {
          message: "Subscriptions are not enabled",
          code: PADDLE_ERROR_CODES.SUBSCRIPTIONS_NOT_ENABLED,
        });
      }
      const { user } = ctx.context.session;
      if (options.subscription.requireEmailVerification && !user.emailVerified) {
        throw new APIError("FORBIDDEN", {
          message: "Email verification required",
          code: PADDLE_ERROR_CODES.EMAIL_VERIFICATION_REQUIRED,
        });
      }
      const plans = await resolvePlans(options.subscription.plans);
      const resolved = resolvePriceId(plans, ctx.body.plan, ctx.body.annual);
      if (!resolved) {
        throw new APIError("BAD_REQUEST", { message: `Unknown plan: ${ctx.body.plan}`, code: PADDLE_ERROR_CODES.UNKNOWN_PLAN });
      }
      if (!options.subscription.allowMultipleSubscriptions) {
        const subscriptions: Array<{ status: string }> = await ctx.context.adapter.findMany({
          model: "subscription",
          where: [{ field: "referenceId", value: user.id }],
        });
        // A second checkout would start a second subscription and bill the user twice.
        if (subscriptions.some((subscription) => subscription.status !== "canceled")) {
          throw new APIError("BAD_REQUEST", {
            message: "You already have a subscription. Change its plan instead of starting a new checkout.",
            code: PADDLE_ERROR_CODES.ALREADY_SUBSCRIBED,
          });
        }
      }
      const customerId = await getOrCreatePaddleCustomer({
        options,
        adapter: ctx.context.adapter,
        user,
      });
      const transaction = await withPaddleErrors(() =>
        options.paddleClient.transactions.create({
          items: [{ priceId: resolved.priceId, quantity: ctx.body.quantity }],
          customerId,
          customData: { ...ctx.body.customData, userId: user.id },
        }),
      );
      return ctx.json({
        transactionId: transaction.id,
        url: buildCheckoutUrl({
          checkoutPage: options.checkoutPage,
          checkoutParam: options.checkoutParam,
          baseURL: ctx.context.baseURL,
          transactionId: transaction.id,
        }),
        redirect: !ctx.body.disableRedirect,
      });
    },
  );
