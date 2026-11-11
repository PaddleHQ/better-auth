import { describe, expect, it } from "vitest";
import { reduceSubscriptionEvent } from "../src/webhook/reducer";

const plans = [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }];

function payload(overrides: Record<string, any> = {}) {
  return {
    id: "sub_1",
    customerId: "ctm_new",
    status: "active",
    customData: { userId: "user_1", plan: "pro" },
    items: [{ price: { id: "pri_monthly" }, quantity: 1, trialDates: null }],
    currentBillingPeriod: { startsAt: "2026-07-01T00:00:00Z", endsAt: "2026-08-01T00:00:00Z" },
    scheduledChange: null,
    ...overrides,
  };
}

function reduce(overrides: Record<string, any> = {}) {
  return reduceSubscriptionEvent({
    eventType: "subscription.created",
    occurredAt: "2026-07-01T00:00:10Z",
    data: payload(),
    existing: null,
    plans,
    revokePastDue: false,
    ...overrides,
  });
}

describe("reduceSubscriptionEvent", () => {
  it("upserts a new active subscription and grants access", () => {
    const result = reduce();
    expect(result).toMatchObject({
      action: "upsert",
      access: { grant: "active" },
      row: {
        paddleSubscriptionId: "sub_1",
        referenceId: "user_1",
        plan: "pro",
        priceId: "pri_monthly",
        status: "active",
        quantity: 1,
        cancelAtPeriodEnd: false,
        periodStart: new Date("2026-07-01T00:00:00Z"),
        periodEnd: new Date("2026-08-01T00:00:00Z"),
        lastEventAt: new Date("2026-07-01T00:00:10Z"),
      },
    });
  });

  it("skips events older than the last applied one (out-of-order delivery)", () => {
    const result = reduce({
      existing: { status: "active", lastEventAt: new Date("2026-07-02T00:00:00Z") },
    });
    expect(result).toEqual({ action: "skip", reason: "stale event" });
  });

  it("skips redelivery with an identical occurredAt (idempotent callbacks)", () => {
    const result = reduce({
      existing: { status: "active", lastEventAt: new Date("2026-07-01T00:00:10Z") },
    });
    expect(result).toEqual({ action: "skip", reason: "stale event" });
  });

  it("coerces a string lastEventAt (e.g. from a real SQL adapter round-trip) before comparing", () => {
    const result = reduce({
      existing: { status: "active", lastEventAt: "2026-07-02T00:00:00Z" as any },
    });
    expect(result).toEqual({ action: "skip", reason: "stale event" });
  });

  it("skips a malformed occurredAt before any comparison, without persisting an Invalid Date watermark", () => {
    const result = reduce({ occurredAt: "not-a-date" });
    expect(result).toEqual({ action: "skip", reason: "invalid occurredAt" });
  });

  it("grants trialing access for trial subscriptions", () => {
    const result = reduce({ data: payload({ status: "trialing" }) });
    expect(result).toMatchObject({ access: { grant: "trialing" } });
  });

  it("revokes on cancellation", () => {
    const result = reduce({
      eventType: "subscription.canceled",
      data: payload({ status: "canceled" }),
      existing: { status: "active", lastEventAt: new Date("2026-06-01T00:00:00Z") },
    });
    expect(result).toMatchObject({ action: "upsert", access: { revoke: "canceled" } });
  });

  it("treats resume from paused as a grant with reason resumed", () => {
    const result = reduce({
      eventType: "subscription.resumed",
      existing: { status: "paused", lastEventAt: new Date("2026-06-01T00:00:00Z") },
    });
    expect(result).toMatchObject({ access: { grant: "resumed" } });
  });

  it("revokes on pause", () => {
    const result = reduce({
      eventType: "subscription.paused",
      data: payload({ status: "paused" }),
      existing: { status: "active", lastEventAt: new Date("2026-06-01T00:00:00Z") },
    });
    expect(result).toMatchObject({ access: { revoke: "paused" } });
  });

  it("only revokes past_due when configured", () => {
    const existing = { status: "active", lastEventAt: new Date("2026-06-01T00:00:00Z") };
    const pastDue = payload({ status: "past_due" });
    expect(
      reduce({ eventType: "subscription.updated", data: pastDue, existing }),
    ).toMatchObject({ access: null });
    expect(
      reduce({ eventType: "subscription.updated", data: pastDue, existing, revokePastDue: true }),
    ).toMatchObject({ access: { revoke: "past_due" } });
  });

  it("revokes when a past_due subscription that kept access is canceled", () => {
    const result = reduce({
      eventType: "subscription.canceled",
      data: payload({ status: "canceled" }),
      existing: { status: "past_due", lastEventAt: new Date("2026-06-01T00:00:00Z") },
    });
    expect(result).toMatchObject({ access: { revoke: "canceled" } });
  });

  it("revokes when a past_due subscription that kept access is paused", () => {
    const result = reduce({
      eventType: "subscription.paused",
      data: payload({ status: "paused" }),
      existing: { status: "past_due", lastEventAt: new Date("2026-06-01T00:00:00Z") },
    });
    expect(result).toMatchObject({ access: { revoke: "paused" } });
  });

  it("does not revoke a second time on cancel when past_due already revoked", () => {
    const result = reduce({
      eventType: "subscription.canceled",
      data: payload({ status: "canceled" }),
      existing: { status: "past_due", lastEventAt: new Date("2026-06-01T00:00:00Z") },
      revokePastDue: true,
    });
    expect(result).toMatchObject({ action: "upsert", access: null });
  });

  it("emits no access change when status is unchanged", () => {
    const result = reduce({
      eventType: "subscription.updated",
      existing: { status: "active", lastEventAt: new Date("2026-06-01T00:00:00Z") },
    });
    expect(result).toMatchObject({ action: "upsert", access: null });
  });

  it("derives cancelAtPeriodEnd and scheduledChange from a scheduled cancel", () => {
    const result = reduce({
      eventType: "subscription.updated",
      data: payload({ scheduledChange: { action: "cancel", effectiveAt: "2026-08-01T00:00:00Z" } }),
      existing: { status: "active", lastEventAt: new Date("2026-06-01T00:00:00Z") },
    });
    expect(result).toMatchObject({
      row: { cancelAtPeriodEnd: true, scheduledChange: expect.stringContaining("cancel") },
    });
  });

  it("maps the price id to its plan when custom_data has no plan", () => {
    const result = reduce({ data: payload({ customData: { userId: "user_1" } }) });
    expect(result).toMatchObject({ row: { plan: "pro" } });
  });

  it("follows the price after a plan change, even though custom_data still names the old plan", () => {
    const result = reduce({
      eventType: "subscription.updated",
      plans: [...plans, { name: "team", priceId: "pri_team" }],
      data: payload({ items: [{ price: { id: "pri_team" }, quantity: 1 }] }),
    });
    expect(result).toMatchObject({ row: { plan: "team", priceId: "pri_team" } });
  });

  it("leaves plan null for a price that isn't a configured plan, whatever custom_data claims", () => {
    const result = reduce({ data: payload({ items: [{ price: { id: "pri_unlisted" }, quantity: 1 }] }) });
    expect(result).toMatchObject({ row: { plan: null, priceId: "pri_unlisted" } });
  });

  it("maps trial dates from the first item", () => {
    const result = reduce({
      data: payload({
        status: "trialing",
        items: [{
          price: { id: "pri_monthly" },
          quantity: 1,
          trialDates: { startsAt: "2026-07-01T00:00:00Z", endsAt: "2026-07-15T00:00:00Z" },
        }],
      }),
    });
    expect(result).toMatchObject({
      row: { trialStart: new Date("2026-07-01T00:00:00Z"), trialEnd: new Date("2026-07-15T00:00:00Z") },
    });
  });
});
