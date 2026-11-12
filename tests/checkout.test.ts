import { describe, expect, it } from "vitest";
import { page, transaction } from "./helpers/mock-paddle";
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
        customData: { userId: user.id },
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

  it.each(["active", "trialing", "past_due", "paused"])(
    "refuses a second checkout while the user has a %s subscription",
    async (status) => {
      const { auth, db, mock, signUp } = createTestAuth();
      const { headers, user } = await signUp();
      seedSubscription(db, user.id, status);
      await expect(auth.api.paddleCheckout({ body: { plan: "pro" }, headers })).rejects.toMatchObject({
        status: "BAD_REQUEST",
        body: { code: "ALREADY_SUBSCRIBED" },
      });
      expect(mock.transactions.create).not.toHaveBeenCalled();
    },
  );

  it("refuses a second checkout when Paddle has a subscription the webhook hasn't mirrored yet", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    mock.subscriptions.list.mockReturnValueOnce(page([{ id: "sub_paid", status: "active" }]));
    await expect(auth.api.paddleCheckout({ body: { plan: "pro" }, headers })).rejects.toMatchObject({
      status: "BAD_REQUEST",
      body: { code: "ALREADY_SUBSCRIBED" },
    });
    expect(db.subscription).toHaveLength(0);
    expect(mock.subscriptions.list).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: ["ctm_new"],
        status: ["active", "trialing", "past_due", "paused"],
      }),
    );
    expect(mock.transactions.create).not.toHaveBeenCalled();
  });

  it("cancels the user's earlier unpaid checkout so only one can be paid", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    mock.transactions.list.mockReturnValueOnce(
      page([
        transaction({ id: "txn_open", status: "ready", customData: { userId: user.id } }),
        transaction({ id: "txn_seller", status: "ready", customData: null }),
      ]),
    );
    await auth.api.paddleCheckout({ body: { plan: "pro" }, headers });
    expect(mock.transactions.list).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: ["ctm_new"], status: ["draft", "ready"] }),
    );
    expect(mock.transactions.update).toHaveBeenCalledOnce();
    expect(mock.transactions.update).toHaveBeenCalledWith("txn_open", { status: "canceled" });
    expect(mock.transactions.create).toHaveBeenCalledOnce();
  });

  it("allows checkout again once the earlier subscription is canceled", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    seedSubscription(db, user.id, "canceled");
    await auth.api.paddleCheckout({ body: { plan: "pro" }, headers });
    expect(mock.transactions.create).toHaveBeenCalledOnce();
  });

  it("allows a second checkout when allowMultipleSubscriptions is set", async () => {
    const { auth, db, mock, signUp } = createTestAuth({
      subscription: {
        enabled: true,
        plans: [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }],
        allowMultipleSubscriptions: true,
      },
    });
    const { headers, user } = await signUp();
    seedSubscription(db, user.id, "active");
    await auth.api.paddleCheckout({ body: { plan: "pro" }, headers });
    expect(mock.transactions.create).toHaveBeenCalledOnce();
    expect(mock.subscriptions.list).not.toHaveBeenCalled();
    expect(mock.transactions.update).not.toHaveBeenCalled();
  });

  it("is not blocked by another user's subscription", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    seedSubscription(db, "someone_else", "active");
    await auth.api.paddleCheckout({ body: { plan: "pro" }, headers });
    expect(mock.transactions.create).toHaveBeenCalledOnce();
  });
});

function seedSubscription(db: Record<string, any[]>, userId: string, status: string) {
  db.subscription.push({
    id: `local_${db.subscription.length + 1}`,
    referenceId: userId,
    paddleCustomerId: "ctm_new",
    paddleSubscriptionId: `sub_${db.subscription.length + 1}`,
    plan: "pro",
    priceId: "pri_monthly",
    status,
    quantity: 1,
  });
}
