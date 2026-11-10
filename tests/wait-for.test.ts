import { describe, expect, it } from "vitest";
import { createAuthClient } from "better-auth/client";
import { paddleClient } from "../src/client";

type Reply = { status: number; body: unknown };

function clientReplying(replies: Reply[]) {
  const calls: string[] = [];
  const client = createAuthClient({
    baseURL: "http://localhost:3000",
    plugins: [paddleClient()],
    fetchOptions: {
      customFetchImpl: async (url) => {
        calls.push(String(url));
        const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
        return new Response(JSON.stringify(reply.body), {
          status: reply.status,
          headers: { "content-type": "application/json" },
        });
      },
    },
  });
  return { client, calls };
}

const row = (paddleTransactionId: string | null) => ({
  paddleSubscriptionId: "sub_1",
  paddleTransactionId,
  status: "active",
});

describe("paddle.subscription.waitFor", () => {
  it("checks immediately and returns the row without waiting when it already exists", async () => {
    const { client, calls } = clientReplying([{ status: 200, body: [row("txn_1")] }]);
    const started = Date.now();
    const res = await client.paddle.subscription.waitFor({ transactionId: "txn_1", intervalMs: 10_000 });
    expect(res.data).toMatchObject({ paddleSubscriptionId: "sub_1", paddleTransactionId: "txn_1" });
    expect(res.error).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/paddle/subscription/list");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("keeps polling until a row for that transaction appears, ignoring other transactions", async () => {
    const { client, calls } = clientReplying([
      { status: 200, body: [] },
      { status: 200, body: [row("txn_other")] },
      { status: 200, body: [row("txn_other"), row("txn_1")] },
    ]);
    const res = await client.paddle.subscription.waitFor({ transactionId: "txn_1", intervalMs: 5 });
    expect(res.data?.paddleTransactionId).toBe("txn_1");
    expect(calls).toHaveLength(3);
  });

  it("returns a TIMEOUT error when the row never appears", async () => {
    const { client } = clientReplying([{ status: 200, body: [] }]);
    const res = await client.paddle.subscription.waitFor({ transactionId: "txn_1", intervalMs: 5, timeoutMs: 30 });
    expect(res.data).toBeNull();
    expect(res.error).toMatchObject({ code: "TIMEOUT" });
  });

  it("stops at the first failed list call and returns its error", async () => {
    const { client, calls } = clientReplying([{ status: 401, body: { message: "Unauthorized" } }]);
    const res = await client.paddle.subscription.waitFor({ transactionId: "txn_1", intervalMs: 5 });
    expect(res.data).toBeNull();
    expect(res.error).toMatchObject({ status: 401 });
    expect(calls).toHaveLength(1);
  });

  it("stops when the signal aborts", async () => {
    const { client, calls } = clientReplying([{ status: 200, body: [] }]);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const res = await client.paddle.subscription.waitFor({
      transactionId: "txn_1",
      intervalMs: 5,
      timeoutMs: 10_000,
      signal: controller.signal,
    });
    expect(res.error).toMatchObject({ code: "ABORTED" });
    const callsAtAbort = calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.length).toBe(callsAtAbort);
  });

  it("returns ABORTED rather than throwing when the signal aborts mid-request", async () => {
    const controller = new AbortController();
    const client = createAuthClient({
      baseURL: "http://localhost:3000",
      plugins: [paddleClient()],
      fetchOptions: {
        customFetchImpl: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("The operation was aborted.", "AbortError")),
            );
          }),
      },
    });
    setTimeout(() => controller.abort(), 10);
    const res = await client.paddle.subscription.waitFor({ transactionId: "txn_1", signal: controller.signal });
    expect(res.error).toMatchObject({ code: "ABORTED" });
  });
});
