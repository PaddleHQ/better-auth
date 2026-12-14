import { describe, expect, it } from "vitest";
import { createTestAuth } from "./helpers/test-auth";

const PLANS = [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }];

async function seedSubscription(db: Record<string, any[]>, userId: string, overrides: Record<string, any> = {}) {
  db.subscription.push({
    id: `local_${db.subscription.length + 1}`,
    plan: "pro",
    referenceId: userId,
    paddleCustomerId: "ctm_new",
    paddleSubscriptionId: "sub_1",
    paddleTransactionId: "txn_123",
    status: "active",
    priceId: "pri_monthly",
    quantity: 1,
    periodStart: new Date("2026-07-01"),
    periodEnd: new Date("2026-08-01"),
    trialStart: null,
    trialEnd: null,
    cancelAtPeriodEnd: false,
    scheduledChange: null,
    lastEventAt: new Date("2026-07-01"),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
}

describe("subscription verbs", () => {
  it("lists only the current user's subscriptions from the local table", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await seedSubscription(db, "someone_else", { paddleSubscriptionId: "sub_2" });
    const res = await auth.api.paddleSubscriptionList({ headers });
    expect(res).toHaveLength(1);
    expect(res[0].paddleSubscriptionId).toBe("sub_1");
    expect(mock.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it("cancels at next billing period by default", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await auth.api.paddleSubscriptionCancel({ body: {}, headers });
    expect(mock.subscriptions.cancel).toHaveBeenCalledWith("sub_1", { effectiveFrom: "next_billing_period" });
  });

  it("refuses to cancel a subscription owned by another user", async () => {
    const { auth, db, signUp } = createTestAuth();
    const { headers } = await signUp();
    await seedSubscription(db, "someone_else");
    await expect(
      auth.api.paddleSubscriptionCancel({ body: { subscriptionId: "sub_1" }, headers }),
    ).rejects.toMatchObject({ status: "NOT_FOUND" });
  });

  it("restores by clearing the scheduled change", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { cancelAtPeriodEnd: true, scheduledChange: '{"action":"cancel"}' });
    mock.subscriptions.get.mockResolvedValueOnce({ id: "sub_1", status: "active", scheduledChange: { action: "cancel" } });
    await auth.api.paddleSubscriptionRestore({ body: {}, headers });
    expect(mock.subscriptions.update).toHaveBeenCalledWith("sub_1", { scheduledChange: null });
  });

  it("restores a scheduled pause by clearing the scheduled change", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { scheduledChange: '{"action":"pause","effectiveAt":"2026-08-01T00:00:00Z"}' });
    mock.subscriptions.get.mockResolvedValueOnce({
      id: "sub_1",
      status: "active",
      scheduledChange: { action: "pause", effectiveAt: "2026-08-01T00:00:00Z" },
    });
    await auth.api.paddleSubscriptionRestore({ body: {}, headers });
    expect(mock.subscriptions.update).toHaveBeenCalledWith("sub_1", { scheduledChange: null });
  });

  it("restores a change Paddle has scheduled before its webhook reaches the local row", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    mock.subscriptions.get.mockResolvedValueOnce({ id: "sub_1", status: "active", scheduledChange: { action: "cancel" } });
    await auth.api.paddleSubscriptionRestore({ body: {}, headers });
    expect(mock.subscriptions.get).toHaveBeenCalledWith("sub_1");
    expect(mock.subscriptions.update).toHaveBeenCalledWith("sub_1", { scheduledChange: null });
  });

  it("refuses to restore when Paddle has nothing scheduled, even if the local row says otherwise", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { cancelAtPeriodEnd: true, scheduledChange: '{"action":"cancel"}' });
    await expect(auth.api.paddleSubscriptionRestore({ body: {}, headers })).rejects.toMatchObject({
      status: "BAD_REQUEST",
      body: expect.objectContaining({ code: "NOTHING_TO_RESTORE" }),
    });
    expect(mock.subscriptions.update).not.toHaveBeenCalled();
  });

  it("refuses to restore a scheduled resume, which would leave the subscription paused indefinitely", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { status: "paused" });
    mock.subscriptions.get.mockResolvedValueOnce({
      id: "sub_1",
      status: "paused",
      scheduledChange: { action: "resume", effectiveAt: "2026-08-01T00:00:00Z" },
    });
    await expect(auth.api.paddleSubscriptionRestore({ body: {}, headers })).rejects.toMatchObject({
      status: "BAD_REQUEST",
      body: expect.objectContaining({ code: "NOTHING_TO_RESTORE" }),
    });
    expect(mock.subscriptions.update).not.toHaveBeenCalled();
  });

  it("pauses at the next billing period by default", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    const res = await auth.api.paddleSubscriptionPause({ body: {}, headers });
    expect(mock.subscriptions.pause).toHaveBeenCalledWith("sub_1", { effectiveFrom: "next_billing_period" });
    expect(res).toEqual({ subscriptionId: "sub_1", status: "active" });
  });

  it("pauses immediately when asked", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await auth.api.paddleSubscriptionPause({ body: { effectiveFrom: "immediately" }, headers });
    expect(mock.subscriptions.pause).toHaveBeenCalledWith("sub_1", { effectiveFrom: "immediately" });
  });

  it("refuses to pause a subscription owned by another user", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    await seedSubscription(db, "someone_else");
    await expect(
      auth.api.paddleSubscriptionPause({ body: { subscriptionId: "sub_1" }, headers }),
    ).rejects.toMatchObject({ status: "NOT_FOUND" });
    expect(mock.subscriptions.pause).not.toHaveBeenCalled();
  });

  it("resumes a paused subscription immediately", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { status: "paused" });
    mock.subscriptions.get.mockResolvedValueOnce({ id: "sub_1", status: "paused", scheduledChange: null });
    const res = await auth.api.paddleSubscriptionResume({ body: {}, headers });
    expect(mock.subscriptions.resume).toHaveBeenCalledWith("sub_1", { effectiveFrom: "immediately" });
    expect(res).toEqual({ subscriptionId: "sub_1", status: "active" });
  });

  it("passes onResume through when resuming", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { status: "paused" });
    mock.subscriptions.get.mockResolvedValueOnce({ id: "sub_1", status: "paused", scheduledChange: null });
    await auth.api.paddleSubscriptionResume({ body: { onResume: "continue_existing_billing_period" }, headers });
    expect(mock.subscriptions.resume).toHaveBeenCalledWith("sub_1", {
      effectiveFrom: "immediately",
      onResume: "continue_existing_billing_period",
    });
  });

  it("resumes a subscription Paddle has paused before its webhook reaches the local row", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    mock.subscriptions.get.mockResolvedValueOnce({ id: "sub_1", status: "paused", scheduledChange: null });
    await auth.api.paddleSubscriptionResume({ body: {}, headers });
    expect(mock.subscriptions.get).toHaveBeenCalledWith("sub_1");
    expect(mock.subscriptions.resume).toHaveBeenCalledWith("sub_1", { effectiveFrom: "immediately" });
  });

  it("refuses to resume a subscription Paddle says is not paused, even if the local row says it is", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { status: "paused" });
    mock.subscriptions.get.mockResolvedValueOnce({
      id: "sub_1",
      status: "active",
      scheduledChange: { action: "pause", effectiveAt: "2026-08-01T00:00:00Z" },
    });
    await expect(auth.api.paddleSubscriptionResume({ body: {}, headers })).rejects.toMatchObject({
      status: "BAD_REQUEST",
      body: expect.objectContaining({ code: "NOT_PAUSED" }),
    });
    expect(mock.subscriptions.resume).not.toHaveBeenCalled();
  });

  it("ignores a proration mode sent by the caller, so a user can't pick one that skips the charge", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await auth.api.paddleSubscriptionUpdate({
      body: { plan: "pro", annual: true, prorationBillingMode: "do_not_bill" } as any,
      headers,
    });
    expect(mock.subscriptions.update).toHaveBeenCalledWith("sub_1", {
      items: [{ priceId: "pri_annual", quantity: 1 }],
      prorationBillingMode: "prorated_immediately",
    });
  });

  it("bills plan changes with the proration mode configured on the server", async () => {
    const { auth, db, mock, signUp } = createTestAuth({
      subscription: { enabled: true, plans: PLANS, prorationBillingMode: "full_next_billing_period" },
    });
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await auth.api.paddleSubscriptionUpdate({ body: { plan: "pro", annual: true }, headers });
    expect(mock.subscriptions.update).toHaveBeenCalledWith("sub_1", {
      items: [{ priceId: "pri_annual", quantity: 1 }],
      prorationBillingMode: "full_next_billing_period",
    });
  });

  it("resolves the proration mode per change when it is configured as a function", async () => {
    const seen: any[] = [];
    const { auth, db, mock, signUp } = createTestAuth({
      subscription: {
        enabled: true,
        plans: PLANS,
        prorationBillingMode: (change) => {
          seen.push(change);
          return change.subscription.status === "trialing" ? "do_not_bill" : "prorated_immediately";
        },
      },
    });
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { status: "trialing" });
    await auth.api.paddleSubscriptionUpdate({ body: { plan: "pro", annual: true }, headers });
    expect(mock.subscriptions.update).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({ prorationBillingMode: "do_not_bill" }),
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      subscription: { referenceId: user.id, paddleSubscriptionId: "sub_1", priceId: "pri_monthly" },
      plan: { name: "pro" },
      priceId: "pri_annual",
    });
  });

  it("updates the plan with the default proration mode", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await auth.api.paddleSubscriptionUpdate({ body: { plan: "pro", annual: true }, headers });
    expect(mock.subscriptions.update).toHaveBeenCalledWith("sub_1", {
      items: [{ priceId: "pri_annual", quantity: 1 }],
      prorationBillingMode: "prorated_immediately",
    });
  });

  it("previews a plan change with the same request update would send, without updating", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { quantity: 3 });
    const res = await auth.api.paddleSubscriptionPreview({ body: { plan: "pro", annual: true }, headers });
    expect(mock.subscriptions.previewUpdate).toHaveBeenCalledWith("sub_1", {
      items: [{ priceId: "pri_annual", quantity: 3 }],
      prorationBillingMode: "prorated_immediately",
    });
    expect(mock.subscriptions.update).not.toHaveBeenCalled();
    expect(res).toEqual({
      subscriptionId: "sub_1",
      currencyCode: "USD",
      immediate: { action: "charge", amount: "1250" },
      next: { amount: "2900", billedAt: "2026-08-01T00:00:00Z" },
    });
  });

  it("reports a downgrade's immediate proration as a credit", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id, { priceId: "pri_annual" });
    mock.subscriptions.previewUpdate.mockResolvedValueOnce({
      currencyCode: "USD",
      nextBilledAt: "2026-08-01T00:00:00Z",
      immediateTransaction: { details: { totals: { grandTotal: "0" } } },
      nextTransaction: { details: { totals: { grandTotal: "2900" } } },
      updateSummary: { result: { action: "credit", amount: "8000", currencyCode: "USD" } },
    });
    const res = await auth.api.paddleSubscriptionPreview({ body: { plan: "pro" }, headers });
    expect(res.immediate).toEqual({ action: "credit", amount: "8000" });
  });

  it("returns no immediate amount when the change is billed at the next period", async () => {
    const { auth, db, mock, signUp } = createTestAuth({
      subscription: { enabled: true, plans: PLANS, prorationBillingMode: "prorated_next_billing_period" },
    });
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    mock.subscriptions.previewUpdate.mockResolvedValueOnce({
      currencyCode: "USD",
      nextBilledAt: "2026-08-01T00:00:00Z",
      immediateTransaction: null,
      nextTransaction: { details: { totals: { grandTotal: "4150" } } },
      updateSummary: { result: { action: "charge", amount: "1250", currencyCode: "USD" } },
    });
    const res = await auth.api.paddleSubscriptionPreview({ body: { plan: "pro", annual: true }, headers });
    expect(mock.subscriptions.previewUpdate).toHaveBeenCalledWith(
      "sub_1",
      expect.objectContaining({ prorationBillingMode: "prorated_next_billing_period" }),
    );
    expect(res.immediate).toBeNull();
    expect(res.next).toEqual({ amount: "4150", billedAt: "2026-08-01T00:00:00Z" });
  });

  it("returns no immediate amount when the change bills nothing now", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    mock.subscriptions.previewUpdate.mockResolvedValueOnce({
      currencyCode: "GBP",
      nextBilledAt: "2026-08-01T00:00:00Z",
      immediateTransaction: null,
      nextTransaction: { details: { totals: { grandTotal: "747" } } },
      updateSummary: null,
    });
    const res = await auth.api.paddleSubscriptionPreview({ body: { plan: "pro" }, headers });
    expect(res.immediate).toBeNull();
    expect(res.next).toEqual({ amount: "747", billedAt: "2026-08-01T00:00:00Z" });
  });

  it("400s when previewing an unknown plan", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await expect(
      auth.api.paddleSubscriptionPreview({ body: { plan: "enterprise" }, headers }),
    ).rejects.toMatchObject({ status: "BAD_REQUEST", body: expect.objectContaining({ code: "UNKNOWN_PLAN" }) });
    expect(mock.subscriptions.previewUpdate).not.toHaveBeenCalled();
  });

  it("404s when the user has no subscription", async () => {
    const { auth, signUp } = createTestAuth();
    const { headers } = await signUp();
    await expect(auth.api.paddleSubscriptionCancel({ body: {}, headers })).rejects.toMatchObject({
      status: "NOT_FOUND",
      body: expect.objectContaining({ code: "SUBSCRIPTION_NOT_FOUND" }),
    });
  });

  it("400s when multiple active subscriptions exist and no subscriptionId is given", async () => {
    const { auth, db, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await seedSubscription(db, user.id, { paddleSubscriptionId: "sub_2" });
    await expect(auth.api.paddleSubscriptionCancel({ body: {}, headers })).rejects.toMatchObject({
      status: "BAD_REQUEST",
      body: expect.objectContaining({ code: "MULTIPLE_SUBSCRIPTIONS" }),
    });
  });

  it("targets the requested subscription when subscriptionId disambiguates", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await seedSubscription(db, user.id, { paddleSubscriptionId: "sub_2" });
    await auth.api.paddleSubscriptionCancel({ body: { subscriptionId: "sub_2" }, headers });
    expect(mock.subscriptions.cancel).toHaveBeenCalledWith("sub_2", { effectiveFrom: "next_billing_period" });
  });

  it("translates a Paddle ApiError from subscriptions.cancel into a structured 4xx", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    mock.subscriptions.cancel.mockRejectedValueOnce({
      code: "subscription_update_when_canceled",
      detail: "Subscription is already canceled and cannot be updated.",
      type: "request_error",
    });
    await expect(
      auth.api.paddleSubscriptionCancel({ body: {}, headers }),
    ).rejects.toMatchObject({
      status: "UNPROCESSABLE_ENTITY",
      body: expect.objectContaining({
        message: "Subscription is already canceled and cannot be updated.",
      }),
    });
  });

  it("404s on a foreign subscriptionId even when the caller owns a subscription", async () => {
    const { auth, db, signUp } = createTestAuth();
    const { headers, user } = await signUp();
    await seedSubscription(db, user.id);
    await seedSubscription(db, "someone_else", { paddleSubscriptionId: "sub_theirs" });
    await expect(
      auth.api.paddleSubscriptionCancel({ body: { subscriptionId: "sub_theirs" }, headers }),
    ).rejects.toMatchObject({ status: "NOT_FOUND", body: expect.objectContaining({ code: "SUBSCRIPTION_NOT_FOUND" }) });
  });
});
