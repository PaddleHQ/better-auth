import { describe, expect, it } from "vitest";
import { getSchema } from "../src/schema";

describe("getSchema", () => {
  const schema = getSchema()!;

  it("adds optional non-input paddleCustomerId to user", () => {
    const field = schema.user!.fields!.paddleCustomerId!;
    expect(field).toMatchObject({ type: "string", required: false, input: false });
  });

  it("defines the subscription table with required correlation fields", () => {
    const fields = schema.subscription!.fields!;
    expect(fields.referenceId).toMatchObject({ type: "string", required: true });
    expect(fields.paddleSubscriptionId).toMatchObject({ type: "string", unique: true });
    expect(fields.status).toMatchObject({ type: "string" });
    expect(fields.lastEventAt).toMatchObject({ type: "date" });
  });

  it("declares every SubscriptionRow field", () => {
    const expected = [
      "plan", "referenceId", "paddleCustomerId", "paddleSubscriptionId",
      "paddleTransactionId", "status", "priceId", "quantity",
      "periodStart", "periodEnd", "trialStart", "trialEnd",
      "cancelAtPeriodEnd", "scheduledChange", "lastEventAt", "createdAt", "updatedAt",
    ];
    expect(Object.keys(schema.subscription!.fields!).sort()).toEqual(expected.sort());
  });
});
