import type { BetterAuthPlugin } from "better-auth";

export function getSchema(): BetterAuthPlugin["schema"] {
  return {
    user: {
      fields: {
        paddleCustomerId: { type: "string", required: false, input: false },
      },
    },
    subscription: {
      fields: {
        plan: { type: "string", required: false },
        referenceId: { type: "string", required: true },
        paddleCustomerId: { type: "string", required: true },
        paddleSubscriptionId: { type: "string", required: true, unique: true },
        paddleTransactionId: { type: "string", required: false },
        status: { type: "string", required: true },
        priceId: { type: "string", required: false },
        quantity: { type: "number", required: false, defaultValue: 1 },
        periodStart: { type: "date", required: false },
        periodEnd: { type: "date", required: false },
        trialStart: { type: "date", required: false },
        trialEnd: { type: "date", required: false },
        cancelAtPeriodEnd: { type: "boolean", required: false, defaultValue: false },
        scheduledChange: { type: "string", required: false },
        lastEventAt: { type: "date", required: true },
        createdAt: { type: "date", required: true, defaultValue: () => new Date() },
        updatedAt: { type: "date", required: true, defaultValue: () => new Date() },
      },
    },
  } satisfies BetterAuthPlugin["schema"];
}
