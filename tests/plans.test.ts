import { describe, expect, it } from "vitest";
import { planNameByPriceId, resolvePlans, resolvePriceId } from "../src/plans";

const plans = [
  { name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" },
  { name: "starter", priceId: "pri_starter" },
];

describe("resolvePriceId", () => {
  it("resolves monthly price by plan name", () => {
    expect(resolvePriceId(plans, "pro")).toEqual({ plan: plans[0], priceId: "pri_monthly" });
  });
  it("resolves annual price when annual=true", () => {
    expect(resolvePriceId(plans, "pro", true)?.priceId).toBe("pri_annual");
  });
  it("falls back to monthly when annual requested but not configured", () => {
    expect(resolvePriceId(plans, "starter", true)?.priceId).toBe("pri_starter");
  });
  it("returns null for unknown plan", () => {
    expect(resolvePriceId(plans, "enterprise")).toBeNull();
  });
  it("matches plan names case-insensitively", () => {
    expect(resolvePriceId(plans, "PRO")?.priceId).toBe("pri_monthly");
  });
});

describe("planNameByPriceId", () => {
  it("maps monthly and annual price ids back to the plan name", () => {
    expect(planNameByPriceId(plans, "pri_monthly")).toBe("pro");
    expect(planNameByPriceId(plans, "pri_annual")).toBe("pro");
  });
  it("returns null for unknown price id", () => {
    expect(planNameByPriceId(plans, "pri_nope")).toBeNull();
  });
});

describe("resolvePlans", () => {
  it("returns static arrays as-is and awaits functions", async () => {
    expect(await resolvePlans(plans)).toBe(plans);
    expect(await resolvePlans(async () => plans)).toBe(plans);
  });
});
