import { describe, expect, it } from "vitest";
import { createTestAuth } from "./helpers/test-auth";

describe("POST /paddle/checkout", () => {
  it("creates a transaction for the resolved plan and returns the checkout page url", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    const res = await auth.api.paddleCheckout({ body: { plan: "pro" }, headers });
    expect(mock.transactions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [{ priceId: "pri_monthly", quantity: 1 }],
        customerId: "ctm_new",
        customData: expect.objectContaining({ userId: user.id, plan: "pro" }),
      }),
    );
    expect(res).toEqual({
      transactionId: "txn_123",
      url: "http://localhost:3000/checkout?txn=txn_123",
      redirect: true,
    });
  });

  it("returns redirect: false when disableRedirect is set, so the caller can open checkout in place", async () => {
    const { auth, signUp } = createTestAuth();
    const { headers } = await signUp();
    const res = await auth.api.paddleCheckout({ body: { plan: "pro", disableRedirect: true }, headers });
    expect(res).toMatchObject({ transactionId: "txn_123", redirect: false });
  });

  it("uses the annual price when annual=true", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    await auth.api.paddleCheckout({ body: { plan: "pro", annual: true }, headers });
    expect(mock.transactions.create).toHaveBeenCalledWith(
      expect.objectContaining({ items: [{ priceId: "pri_annual", quantity: 1 }] }),
    );
  });

  it("passes the requested quantity through to the transaction", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    await auth.api.paddleCheckout({ body: { plan: "pro", quantity: 3 }, headers });
    expect(mock.transactions.create).toHaveBeenCalledWith(
      expect.objectContaining({ items: [{ priceId: "pri_monthly", quantity: 3 }] }),
    );
  });

  it("rejects unknown plans with 400", async () => {
    const { auth, signUp } = createTestAuth();
    const { headers } = await signUp();
    await expect(auth.api.paddleCheckout({ body: { plan: "enterprise" }, headers })).rejects.toMatchObject({
      status: "BAD_REQUEST",
    });
  });

  it("rejects unauthenticated calls", async () => {
    const { auth } = createTestAuth();
    await expect(auth.api.paddleCheckout({ body: { plan: "pro" }, headers: new Headers() })).rejects.toMatchObject({
      status: "UNAUTHORIZED",
    });
  });

  it("rejects unverified emails when requireEmailVerification is set", async () => {
    const { auth, signUp } = createTestAuth({
      subscription: {
        enabled: true,
        plans: [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }],
        requireEmailVerification: true,
      },
    });
    const { headers } = await signUp();
    await expect(auth.api.paddleCheckout({ body: { plan: "pro" }, headers })).rejects.toMatchObject({
      status: "FORBIDDEN",
    });
  });
});
