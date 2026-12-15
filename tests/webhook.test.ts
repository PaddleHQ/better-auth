import { describe, expect, it, vi } from "vitest";
import { createTestAuth } from "./helpers/test-auth";

function subscriptionEvent(overrides: Record<string, any> = {}) {
  return {
    eventType: "subscription.created",
    occurredAt: "2026-07-01T00:00:10Z",
    data: {
      id: "sub_1",
      customerId: "ctm_new",
      status: "active",
      customData: { userId: "user_x", plan: "pro" },
      items: [{ price: { id: "pri_monthly" }, quantity: 1 }],
      currentBillingPeriod: { startsAt: "2026-07-01T00:00:00Z", endsAt: "2026-08-01T00:00:00Z" },
      scheduledChange: null,
    },
    ...overrides,
  };
}

function webhookRequest(body = "{}") {
  return new Request("http://localhost:3000/api/auth/paddle/webhook", {
    method: "POST",
    headers: { "paddle-signature": "ts=1;h1=abc", "content-type": "application/json" },
    body,
  });
}

describe("POST /paddle/webhook", () => {
  it("rejects invalid signatures with 401 and writes nothing", async () => {
    const { auth, db, mock } = createTestAuth();
    mock.webhooks.unmarshal.mockRejectedValueOnce(new Error("bad signature"));
    const res = await auth.handler(webhookRequest());
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "INVALID_SIGNATURE" });
    expect(db.subscription).toHaveLength(0);
  });

  it("rejects a request without a signature with 401", async () => {
    const { auth, mock } = createTestAuth();
    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/paddle/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "MISSING_SIGNATURE" });
    expect(mock.webhooks.unmarshal).not.toHaveBeenCalled();
  });

  it("creates a subscription row from subscription.created and fires callbacks", async () => {
    const onGrantAccess = vi.fn();
    const onEvent = vi.fn();
    const { auth, db, mock, signUp } = createTestAuth({ onGrantAccess, onEvent });
    const { user } = await signUp();
    const event = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" } },
    });
    mock.webhooks.unmarshal.mockResolvedValueOnce(event);

    const res = await auth.handler(webhookRequest(JSON.stringify(event)));
    expect(res.status).toBe(200);
    expect(db.subscription).toHaveLength(1);
    expect(db.subscription[0]).toMatchObject({
      paddleSubscriptionId: "sub_1",
      referenceId: user.id,
      plan: "pro",
      status: "active",
    });
    expect(onGrantAccess).toHaveBeenCalledWith(
      expect.objectContaining({ userId: user.id, reason: "active" }),
    );
    expect(onEvent).toHaveBeenCalledOnce();
  });

  it("updates the existing row on subscription.updated and skips stale events", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { user } = await signUp();
    const created = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" } },
    });
    mock.webhooks.unmarshal.mockResolvedValueOnce(created);
    await auth.handler(webhookRequest(JSON.stringify(created)));

    const canceled = {
      ...created,
      eventType: "subscription.canceled",
      occurredAt: "2026-07-05T00:00:00Z",
      data: { ...created.data, status: "canceled" },
    };
    mock.webhooks.unmarshal.mockResolvedValueOnce(canceled);
    await auth.handler(webhookRequest(JSON.stringify(canceled)));
    expect(db.subscription).toHaveLength(1);
    expect(db.subscription[0].status).toBe("canceled");

    // replay of the older created event must not resurrect the subscription
    mock.webhooks.unmarshal.mockResolvedValueOnce(created);
    const res = await auth.handler(webhookRequest(JSON.stringify(created)));
    expect(res.status).toBe(200);
    expect(db.subscription[0].status).toBe("canceled");
  });

  it("revokes access once when a subscription fails payment and is then canceled", async () => {
    const onRevokeAccess = vi.fn();
    const { auth, mock, signUp } = createTestAuth({ onRevokeAccess });
    const { user } = await signUp();
    const created = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" } },
    });
    const pastDue = {
      ...created,
      eventType: "subscription.past_due",
      occurredAt: "2026-08-01T00:00:00Z",
      data: { ...created.data, status: "past_due" },
    };
    const canceled = {
      ...created,
      eventType: "subscription.canceled",
      occurredAt: "2026-08-15T00:00:00Z",
      data: { ...created.data, status: "canceled" },
    };
    for (const event of [created, pastDue]) {
      mock.webhooks.unmarshal.mockResolvedValueOnce(event);
      await auth.handler(webhookRequest(JSON.stringify(event)));
    }
    expect(onRevokeAccess).not.toHaveBeenCalled();

    mock.webhooks.unmarshal.mockResolvedValueOnce(canceled);
    await auth.handler(webhookRequest(JSON.stringify(canceled)));
    expect(onRevokeAccess).toHaveBeenCalledOnce();
    expect(onRevokeAccess).toHaveBeenCalledWith(
      expect.objectContaining({ userId: user.id, reason: "canceled" }),
    );
  });

  it("attributes a subscription to the customer's linked user, not to the user custom_data names", async () => {
    const onGrantAccess = vi.fn();
    const { auth, db, mock, signUp } = createTestAuth({ onGrantAccess });
    mock.customers.create.mockResolvedValueOnce({ id: "ctm_victim" });
    const victim = await signUp("victim@example.com");
    mock.customers.create.mockResolvedValueOnce({ id: "ctm_attacker" });
    const attacker = await signUp("attacker@example.com");
    const event = subscriptionEvent({
      data: { ...subscriptionEvent().data, customerId: "ctm_attacker", customData: { userId: victim.user.id } },
    });
    mock.webhooks.unmarshal.mockResolvedValueOnce(event);

    const res = await auth.handler(webhookRequest(JSON.stringify(event)));
    expect(res.status).toBe(200);
    expect(db.subscription).toHaveLength(1);
    expect(db.subscription[0].referenceId).toBe(attacker.user.id);
    expect(onGrantAccess).toHaveBeenCalledWith(expect.objectContaining({ userId: attacker.user.id }));
  });

  it("ignores a subscription whose customer is linked to no user, whatever custom_data claims", async () => {
    const onGrantAccess = vi.fn();
    const { auth, db, mock, signUp } = createTestAuth({ onGrantAccess });
    const { user } = await signUp();
    const event = subscriptionEvent({
      data: { ...subscriptionEvent().data, customerId: "ctm_unlinked", customData: { userId: user.id } },
    });
    mock.webhooks.unmarshal.mockResolvedValueOnce(event);

    const res = await auth.handler(webhookRequest(JSON.stringify(event)));
    expect(res.status).toBe(200);
    expect(db.subscription).toHaveLength(0);
    expect(onGrantAccess).not.toHaveBeenCalled();
  });

  it("keeps the stored owner when the customer's user link is gone", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { user } = await signUp();
    const created = subscriptionEvent();
    mock.webhooks.unmarshal.mockResolvedValueOnce(created);
    await auth.handler(webhookRequest(JSON.stringify(created)));
    db.user[0].paddleCustomerId = null;

    const canceled = {
      ...created,
      eventType: "subscription.canceled",
      occurredAt: "2026-07-05T00:00:00Z",
      data: { ...created.data, status: "canceled" },
    };
    mock.webhooks.unmarshal.mockResolvedValueOnce(canceled);
    await auth.handler(webhookRequest(JSON.stringify(canceled)));
    expect(db.subscription[0]).toMatchObject({ referenceId: user.id, status: "canceled" });
  });

  it("keeps the stored owner when the customer is later linked to a different user", async () => {
    const onGrantAccess = vi.fn();
    const { auth, db, mock, signUp } = createTestAuth({ onGrantAccess });
    const first = await signUp("first@example.com");
    const created = subscriptionEvent();
    mock.webhooks.unmarshal.mockResolvedValueOnce(created);
    await auth.handler(webhookRequest(JSON.stringify(created)));
    db.user[0].paddleCustomerId = null;
    mock.customers.create.mockResolvedValueOnce({ id: "ctm_new" });
    await signUp("second@example.com");

    const updated = { ...created, eventType: "subscription.updated", occurredAt: "2026-07-02T00:00:00Z" };
    mock.webhooks.unmarshal.mockResolvedValueOnce(updated);
    await auth.handler(webhookRequest(JSON.stringify(updated)));
    expect(db.subscription).toHaveLength(1);
    expect(db.subscription[0].referenceId).toBe(first.user.id);
    expect(onGrantAccess).toHaveBeenCalledOnce();
  });

  it("resolves the user via paddleCustomerId when custom_data.userId is missing", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { user } = await signUp(); // signup stores paddleCustomerId=ctm_new on the user
    const event = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: null },
    });
    mock.webhooks.unmarshal.mockResolvedValueOnce(event);
    await auth.handler(webhookRequest(JSON.stringify(event)));
    expect(db.subscription[0].referenceId).toBe(user.id);
  });

  it("does not persist the row when a callback throws, so Paddle's retry re-processes it", async () => {
    const onGrantAccess = vi.fn().mockRejectedValueOnce(new Error("downstream down"));
    const { auth, db, mock, signUp } = createTestAuth({ onGrantAccess });
    const { user } = await signUp();
    const event = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" } },
    });

    mock.webhooks.unmarshal.mockResolvedValueOnce(event);
    const failedRes = await auth.handler(webhookRequest(JSON.stringify(event)));
    expect(failedRes.status).toBeGreaterThanOrEqual(400);
    expect(db.subscription).toHaveLength(0);

    mock.webhooks.unmarshal.mockResolvedValueOnce(event);
    const retryRes = await auth.handler(webhookRequest(JSON.stringify(event)));
    expect(retryRes.status).toBe(200);
    expect(db.subscription).toHaveLength(1);
    expect(onGrantAccess).toHaveBeenCalledTimes(2);
  });

  it("fires onSubscriptionCreated before persisting", async () => {
    let dbLenAtCallback = -1;
    const onSubscriptionCreated = vi.fn((payload: any) => {
      dbLenAtCallback = db.subscription.length;
    });
    const { auth, db, mock, signUp } = createTestAuth({
      subscription: {
        enabled: true,
        plans: [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }],
        onSubscriptionCreated,
      },
    });
    const { user } = await signUp();
    const event = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" } },
    });
    mock.webhooks.unmarshal.mockResolvedValueOnce(event);

    const res = await auth.handler(webhookRequest(JSON.stringify(event)));
    expect(res.status).toBe(200);
    expect(onSubscriptionCreated).toHaveBeenCalledOnce();
    expect(dbLenAtCallback).toBe(0);
    expect(db.subscription).toHaveLength(1);
  });

  it("keeps the originating transaction id when later events omit it", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { user } = await signUp();
    const created = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" }, transactionId: "txn_origin" },
    });
    mock.webhooks.unmarshal.mockResolvedValueOnce(created);
    await auth.handler(webhookRequest(JSON.stringify(created)));

    const { transactionId: _omitted, ...updatedData } = created.data as typeof created.data & { transactionId?: string };
    const updated = { ...created, eventType: "subscription.updated", occurredAt: "2026-07-01T00:00:20Z", data: updatedData };
    mock.webhooks.unmarshal.mockResolvedValueOnce(updated);
    await auth.handler(webhookRequest(JSON.stringify(updated)));

    expect(db.subscription[0].paddleTransactionId).toBe("txn_origin");
  });

  it("fires onSubscriptionCreated once when subscription.created arrives after a newer event", async () => {
    const onSubscriptionCreated = vi.fn();
    const onGrantAccess = vi.fn();
    const { auth, db, mock, signUp } = createTestAuth({
      onGrantAccess,
      subscription: {
        enabled: true,
        plans: [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }],
        onSubscriptionCreated,
      },
    });
    const { user } = await signUp();
    const base = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" } },
    });
    const activated = { ...base, eventType: "subscription.activated", occurredAt: "2026-07-01T00:00:20Z" };
    mock.webhooks.unmarshal.mockResolvedValueOnce(activated);
    await auth.handler(webhookRequest(JSON.stringify(activated)));

    const lateCreated = { ...base, data: { ...base.data, status: "trialing", transactionId: "txn_origin" } };
    mock.webhooks.unmarshal.mockResolvedValueOnce(lateCreated);
    const res = await auth.handler(webhookRequest(JSON.stringify(lateCreated)));

    expect(res.status).toBe(200);
    expect(db.subscription).toHaveLength(1);
    expect(db.subscription[0]).toMatchObject({ status: "active", paddleTransactionId: "txn_origin" });
    expect(onSubscriptionCreated).toHaveBeenCalledOnce();
    expect(onSubscriptionCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: user.id,
        subscription: expect.objectContaining({ status: "active", paddleTransactionId: "txn_origin" }),
      }),
    );
    expect(onGrantAccess).toHaveBeenCalledOnce();

    mock.webhooks.unmarshal.mockResolvedValueOnce(lateCreated);
    await auth.handler(webhookRequest(JSON.stringify(lateCreated)));
    expect(onSubscriptionCreated).toHaveBeenCalledOnce();
  });

  it("recovers when a concurrent delivery inserts the row first (created and activated share occurred_at)", async () => {
    let auth: ReturnType<typeof createTestAuth>["auth"];
    let deliverActivated = async () => {};
    const onSubscriptionCreated = vi.fn(async () => {
      // Runs after this delivery's read and before its insert: the exact window a parallel delivery hits.
      await deliverActivated();
    });
    const setup = createTestAuth({
      subscription: {
        enabled: true,
        plans: [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }],
        onSubscriptionCreated,
      },
    });
    auth = setup.auth;
    const { db, mock, signUp } = setup;
    const { user } = await signUp();
    const base = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" } },
    });
    const created = { ...base, data: { ...base.data, transactionId: "txn_origin" } };
    const activated = { ...base, eventType: "subscription.activated" };
    deliverActivated = async () => {
      mock.webhooks.unmarshal.mockResolvedValueOnce(activated);
      await auth.handler(webhookRequest(JSON.stringify(activated)));
    };

    mock.webhooks.unmarshal.mockResolvedValueOnce(created);
    const res = await auth.handler(webhookRequest(JSON.stringify(created)));

    expect(res.status).toBe(200);
    expect(db.subscription).toHaveLength(1);
    expect(db.subscription[0]).toMatchObject({ status: "active", paddleTransactionId: "txn_origin" });
    expect(onSubscriptionCreated).toHaveBeenCalledOnce();
  });

  it("never lets an older event overwrite a newer one persisted by a concurrent delivery", async () => {
    let auth: ReturnType<typeof createTestAuth>["auth"];
    let deliverCanceled = async () => {};
    const onSubscriptionUpdated = vi.fn(async () => {
      // Runs after the older delivery's read and before its write: the window a parallel delivery hits.
      await deliverCanceled();
    });
    const setup = createTestAuth({
      subscription: {
        enabled: true,
        plans: [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }],
        onSubscriptionUpdated,
      },
    });
    auth = setup.auth;
    const { db, mock, signUp } = setup;
    const { user } = await signUp();
    const created = subscriptionEvent({
      data: { ...subscriptionEvent().data, customData: { userId: user.id, plan: "pro" } },
    });
    mock.webhooks.unmarshal.mockResolvedValueOnce(created);
    await auth.handler(webhookRequest(JSON.stringify(created)));

    const updated = {
      ...created,
      eventType: "subscription.updated",
      occurredAt: "2026-07-02T00:00:00Z",
      data: { ...created.data, items: [{ price: { id: "pri_annual" }, quantity: 1 }] },
    };
    const canceled = {
      ...created,
      eventType: "subscription.canceled",
      occurredAt: "2026-07-03T00:00:00Z",
      data: { ...created.data, status: "canceled" },
    };
    deliverCanceled = async () => {
      mock.webhooks.unmarshal.mockResolvedValueOnce(canceled);
      await auth.handler(webhookRequest(JSON.stringify(canceled)));
    };

    mock.webhooks.unmarshal.mockResolvedValueOnce(updated);
    const res = await auth.handler(webhookRequest(JSON.stringify(updated)));

    expect(res.status).toBe(200);
    expect(db.subscription).toHaveLength(1);
    expect(db.subscription[0]).toMatchObject({ status: "canceled" });
    expect(new Date(db.subscription[0].lastEventAt).toISOString()).toBe("2026-07-03T00:00:00.000Z");
  });

  it("passes non-subscription events to onEvent only", async () => {
    const onEvent = vi.fn();
    const { auth, db, mock } = createTestAuth({ onEvent });
    mock.webhooks.unmarshal.mockResolvedValueOnce({
      eventType: "transaction.completed",
      occurredAt: "2026-07-01T00:00:00Z",
      data: { id: "txn_123" },
    });
    const res = await auth.handler(webhookRequest());
    expect(res.status).toBe(200);
    expect(db.subscription).toHaveLength(0);
    expect(onEvent).toHaveBeenCalledOnce();
  });
});
