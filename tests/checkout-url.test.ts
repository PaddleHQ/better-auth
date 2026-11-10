import { describe, expect, it } from "vitest";
import { buildCheckoutUrl } from "../src/checkout-url";

describe("buildCheckoutUrl", () => {
  it("resolves a relative page against the app origin (not the /api/auth base path)", () => {
    expect(
      buildCheckoutUrl({
        checkoutPage: "/checkout",
        baseURL: "http://localhost:3000/api/auth",
        transactionId: "txn_1",
      }),
    ).toBe("http://localhost:3000/checkout?txn=txn_1");
  });

  it("keeps absolute checkout pages and existing query params", () => {
    expect(
      buildCheckoutUrl({
        checkoutPage: "https://pay.example.com/buy?ref=nav",
        baseURL: "http://localhost:3000/api/auth",
        transactionId: "txn_1",
      }),
    ).toBe("https://pay.example.com/buy?ref=nav&txn=txn_1");
  });

  it("honours a custom param name", () => {
    expect(
      buildCheckoutUrl({
        checkoutPage: "/checkout",
        checkoutParam: "transaction_id",
        baseURL: "http://localhost:3000/api/auth",
        transactionId: "txn_1",
      }),
    ).toContain("?transaction_id=txn_1");
  });
});
