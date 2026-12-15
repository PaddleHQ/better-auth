import type { BetterAuthPlugin } from "better-auth";
import { getOrCreatePaddleCustomer, syncCustomerEmail } from "./customer";
import { checkout } from "./routes/checkout";
import { portal } from "./routes/portal";
import {
  subscriptionCancel,
  subscriptionList,
  subscriptionPause,
  subscriptionPreview,
  subscriptionRestore,
  subscriptionResume,
  subscriptionUpdate,
} from "./routes/subscription";
import { transactionInvoice, transactionList } from "./routes/transaction";
import { webhook } from "./routes/webhook";
import { getSchema } from "./schema";
import type { PaddleOptions } from "./types";

export { PADDLE_ERROR_CODES, type PaddleErrorCode } from "./error-codes";
export type {
  PaddleOptions,
  PaddlePlan,
  PlanChangeContext,
  ProrationBillingMode,
  SubscriptionRow,
} from "./types";
export type { SubscriptionPreviewResult } from "./routes/subscription";
export type { TransactionListResult, TransactionSummary } from "./routes/transaction";

export const paddle = (options: PaddleOptions) => {
  return {
    id: "paddle",
    schema: getSchema(),
    init(ctx) {
      return {
        options: {
          databaseHooks: {
            user: {
              create: {
                after: async (user) => {
                  if (options.createCustomerOnSignUp === false) return;
                  try {
                    await getOrCreatePaddleCustomer({ options, adapter: ctx.adapter, user });
                  } catch (error) {
                    ctx.logger.error("paddle: failed to create customer on signup", error);
                  }
                },
              },
              update: {
                after: async (user) => {
                  try {
                    await syncCustomerEmail({ options, user });
                  } catch (error) {
                    ctx.logger.error("paddle: failed to sync customer email", error);
                  }
                },
              },
            },
          },
        },
      };
    },
    endpoints: {
      paddleCheckout: checkout(options),
      paddlePortal: portal(options),
      paddleWebhook: webhook(options),
      paddleSubscriptionList: subscriptionList(options),
      paddleSubscriptionCancel: subscriptionCancel(options),
      paddleSubscriptionRestore: subscriptionRestore(options),
      paddleSubscriptionUpdate: subscriptionUpdate(options),
      paddleSubscriptionPause: subscriptionPause(options),
      paddleSubscriptionResume: subscriptionResume(options),
      paddleSubscriptionPreview: subscriptionPreview(options),
      paddleTransactionList: transactionList(options),
      paddleTransactionInvoice: transactionInvoice(options),
    },
  } satisfies BetterAuthPlugin;
};
