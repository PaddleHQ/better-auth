import type { BetterAuthClientPlugin } from "better-auth/client";
import type { paddle } from "./index";
import type { SubscriptionRow } from "./types";

export interface WaitForSubscriptionOptions {
  /** The `txn_...` id the checkout was opened for. */
  transactionId: string;
  /** Default 30000. */
  timeoutMs?: number;
  /** Default 500. */
  intervalMs?: number;
  signal?: AbortSignal;
}

export interface WaitForSubscriptionError {
  status: number;
  statusText: string;
  code?: string;
  message?: string;
}

export type WaitForSubscriptionResult =
  | { data: SubscriptionRow; error: null }
  | { data: null; error: WaitForSubscriptionError };

type Fetch = (
  path: string,
  options: { method: "GET"; signal?: AbortSignal },
) => Promise<{ data: unknown; error: WaitForSubscriptionError | null }>;

export const paddleClient = () => {
  return {
    id: "paddle",
    $InferServerPlugin: {} as ReturnType<typeof paddle>,
    pathMethods: {
      "/paddle/checkout": "POST",
      "/paddle/subscription/cancel": "POST",
      "/paddle/subscription/restore": "POST",
      "/paddle/subscription/update": "POST",
      "/paddle/subscription/pause": "POST",
      "/paddle/subscription/resume": "POST",
      "/paddle/subscription/preview": "POST",
      "/paddle/transaction/invoice": "POST",
      "/paddle/portal": "POST",
    },
    getActions: ($fetch) => ({
      paddle: {
        subscription: {
          /**
           * Polls the local subscription list until the row created by `transactionId`'s
           * webhook appears. Bridges the gap between Paddle.js `checkout.completed` and the
           * `subscription.created` webhook landing.
           */
          waitFor: (options: WaitForSubscriptionOptions) =>
            waitForSubscription($fetch as unknown as Fetch, options),
        },
      },
    }),
  } satisfies BetterAuthClientPlugin;
};

async function waitForSubscription(
  $fetch: Fetch,
  { transactionId, timeoutMs = 30_000, intervalMs = 500, signal }: WaitForSubscriptionOptions,
): Promise<WaitForSubscriptionResult> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    if (signal?.aborted) return aborted();
    let response: Awaited<ReturnType<Fetch>>;
    try {
      response = await $fetch("/paddle/subscription/list", { method: "GET", signal });
    } catch (thrown) {
      if (signal?.aborted) return aborted();
      throw thrown;
    }
    if (signal?.aborted) return aborted();
    const { data, error } = response;
    if (error) return { data: null, error };
    const row = (data as SubscriptionRow[] | null)?.find((r) => r.paddleTransactionId === transactionId);
    if (row) return { data: row, error: null };
    if (Date.now() + intervalMs > deadline) {
      return {
        data: null,
        error: {
          status: 408,
          statusText: "Request Timeout",
          code: "TIMEOUT",
          message: `No subscription for ${transactionId} after ${timeoutMs}ms`,
        },
      };
    }
    await sleep(intervalMs, signal);
  }
}

function aborted(): WaitForSubscriptionResult {
  return { data: null, error: { status: 0, statusText: "Aborted", code: "ABORTED", message: "Wait aborted" } };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
  });
}
