import { vi } from "vitest";
import type { Paddle } from "@paddle/paddle-node-sdk";

export function transaction(overrides: Record<string, unknown> = {}) {
  return {
    id: "txn_1",
    status: "completed",
    customerId: "ctm_new",
    subscriptionId: "sub_1",
    invoiceNumber: "325-10001",
    currencyCode: "GBP",
    origin: "subscription_recurring",
    details: { totals: { grandTotal: "747" } },
    billedAt: "2026-11-09T14:57:44.360213Z",
    createdAt: "2026-11-09T14:57:40.000000Z",
    ...overrides,
  };
}

/** A one-page stand-in for the SDK's paginated TransactionCollection. */
export function page(items: unknown[], hasMore = false) {
  const collection = { hasMore: true, next: async () => ((collection.hasMore = hasMore), items) };
  return collection;
}

export function createMockPaddle(): { paddle: Paddle; mock: Record<string, any> } {
  const mock = {
    customers: {
      create: vi.fn(async (body: { email: string }) => ({ id: "ctm_new", email: body.email })),
      get: vi.fn(async (id: string) => ({ id, email: "jed@example.com" })),
      update: vi.fn(async (id: string, body: { email?: string }) => ({ id, ...body })),
      list: vi.fn((_q: unknown) => ({
        async *[Symbol.asyncIterator]() {
          yield { id: "ctm_existing", email: "dupe@example.com" };
        },
      })),
    },
    transactions: {
      create: vi.fn(async () => ({ id: "txn_123", customerId: "ctm_new" })),
      list: vi.fn((_q: unknown) => page([])),
      get: vi.fn(async (id: string) => transaction({ id })),
      update: vi.fn(async (id: string, body: { status?: string }) => transaction({ id, ...body })),
      getInvoicePDF: vi.fn(async () => ({ url: "https://invoices.paddle.example/txn.pdf" })),
    },
    subscriptions: {
      get: vi.fn(async (id: string) => ({ id, status: "active", scheduledChange: null })),
      list: vi.fn((_q: unknown) => page([])),
      cancel: vi.fn(async (id: string) => ({ id, status: "active", scheduledChange: { action: "cancel" } })),
      update: vi.fn(async (id: string) => ({ id, status: "active", scheduledChange: null })),
      pause: vi.fn(async (id: string) => ({ id, status: "active", scheduledChange: { action: "pause" } })),
      resume: vi.fn(async (id: string) => ({ id, status: "active", scheduledChange: null })),
      previewUpdate: vi.fn(async () => ({
        currencyCode: "USD",
        nextBilledAt: "2026-08-01T00:00:00Z",
        immediateTransaction: { details: { totals: { grandTotal: "1250" } } },
        nextTransaction: { details: { totals: { grandTotal: "2900" } } },
        updateSummary: { result: { action: "charge", amount: "1250", currencyCode: "USD" } },
      })),
    },
    customerPortalSessions: {
      create: vi.fn(async (customerId: string, subscriptionIds: string[]) => ({
        id: "cpls_1",
        urls: {
          general: { overview: "https://customer-portal.paddle.com/overview" },
          subscriptions: [
            {
              id: "sub_1",
              cancelSubscription: "https://customer-portal.paddle.com/cancel",
              updateSubscriptionPaymentMethod: "https://customer-portal.paddle.com/update",
            },
          ],
        },
      })),
    },
    webhooks: {
      unmarshal: vi.fn(),
    },
  };
  return { paddle: mock as unknown as Paddle, mock };
}
