import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { z } from "zod";
import { PADDLE_ERROR_CODES } from "../error-codes";
import { withPaddleErrors } from "../paddle-error";
import type { PaddleOptions } from "../types";

export interface TransactionSummary {
  id: string;
  status: string;
  origin: string;
  subscriptionId: string | null;
  invoiceNumber: string | null;
  currencyCode: string;
  /** Grand total in minor units, tax included, as Paddle returns it. */
  total: string | null;
  billedAt: string | null;
  createdAt: string;
}

export interface TransactionListResult {
  transactions: TransactionSummary[];
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

// Manually collected transactions get their invoice at billed, automatic ones at completed.
const INVOICED_STATUSES = new Set(["billed", "completed"]);

async function findPaddleCustomerId(ctx: {
  context: { adapter: any; session: { user: { id: string } } };
}): Promise<string | null> {
  const user = await ctx.context.adapter.findOne({
    model: "user",
    where: [{ field: "id", value: ctx.context.session.user.id }],
  });
  return user?.paddleCustomerId ?? null;
}

export const transactionList = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/transaction/list",
    {
      method: "GET",
      use: [sessionMiddleware],
      query: z
        .object({
          cursor: z.string().optional(),
          perPage: z.coerce.number().int().min(1).max(50).optional(),
        })
        .optional(),
    },
    async (ctx) => {
      const customerId = await findPaddleCustomerId(ctx);
      if (!customerId) {
        return ctx.json<TransactionListResult>({ transactions: [], nextCursor: null });
      }
      const collection = options.paddleClient.transactions.list({
        customerId: [customerId],
        status: ["paid", "completed"],
        orderBy: "billed_at[DESC]",
        ...(ctx.query?.perPage ? { perPage: ctx.query.perPage } : {}),
        ...(ctx.query?.cursor ? { after: ctx.query.cursor } : {}),
      });
      const items = await withPaddleErrors(() => collection.next());
      const transactions = items.map(
        (t): TransactionSummary => ({
          id: t.id,
          status: t.status,
          origin: t.origin,
          subscriptionId: t.subscriptionId,
          invoiceNumber: t.invoiceNumber,
          currencyCode: t.currencyCode,
          total: t.details?.totals?.grandTotal ?? null,
          billedAt: t.billedAt,
          createdAt: t.createdAt,
        }),
      );
      return ctx.json<TransactionListResult>({
        transactions,
        nextCursor: collection.hasMore ? (transactions.at(-1)?.id ?? null) : null,
      });
    },
  );

export const transactionInvoice = (options: PaddleOptions) =>
  createAuthEndpoint(
    "/paddle/transaction/invoice",
    {
      method: "POST",
      use: [sessionMiddleware],
      body: z.object({
        transactionId: z.string(),
        disposition: z.enum(["attachment", "inline"]).optional(),
      }),
    },
    async (ctx) => {
      // One 404 for missing and not-yours alike, so callers can't probe for other customers' transactions.
      const notFound = () => new APIError("NOT_FOUND", { message: "Transaction not found", code: PADDLE_ERROR_CODES.TRANSACTION_NOT_FOUND });
      const customerId = await findPaddleCustomerId(ctx);
      if (!customerId) throw notFound();
      const transaction = await withPaddleErrors(() =>
        options.paddleClient.transactions.get(ctx.body.transactionId),
      ).catch((error) => {
        throw error instanceof APIError && error.status === "NOT_FOUND" ? notFound() : error;
      });
      if (transaction.customerId !== customerId) throw notFound();
      if (!INVOICED_STATUSES.has(transaction.status)) {
        throw new APIError("BAD_REQUEST", {
          message: "This transaction has no invoice yet",
          code: PADDLE_ERROR_CODES.INVOICE_NOT_READY,
        });
      }
      // Paddle's link expires, so it's fetched on every request and never stored.
      const invoice = await withPaddleErrors(() =>
        options.paddleClient.transactions.getInvoicePDF(
          transaction.id,
          ctx.body.disposition ? { disposition: ctx.body.disposition } : {},
        ),
      );
      return ctx.json({ url: invoice.url });
    },
  );
