import { describe, expect, it } from "vitest";
import { createTestAuth } from "./helpers/test-auth";

describe("POST /paddle/portal", () => {
  it("creates a portal session for the user's customer and returns the overview url", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    const res = await auth.api.paddlePortal({ body: {}, headers });
    expect(mock.customerPortalSessions.create).toHaveBeenCalledWith("ctm_new", []);
    expect(res.url).toBe("https://customer-portal.paddle.com/overview");
  });

  it("includes per-subscription deep links when subscriptionId is passed", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    const res = await auth.api.paddlePortal({ body: { subscriptionId: "sub_1" }, headers });
    expect(mock.customerPortalSessions.create).toHaveBeenCalledWith("ctm_new", ["sub_1"]);
    expect(res.cancelUrl).toBe("https://customer-portal.paddle.com/cancel");
    expect(res.updatePaymentMethodUrl).toBe("https://customer-portal.paddle.com/update");
  });

  it("omits deep links when the requested subscriptionId has no portal entry", async () => {
    const { auth, signUp } = createTestAuth();
    const { headers } = await signUp();
    const res = await auth.api.paddlePortal({ body: { subscriptionId: "sub_unknown" }, headers });
    expect(res.url).toBe("https://customer-portal.paddle.com/overview");
    expect(res.cancelUrl).toBeUndefined();
    expect(res.updatePaymentMethodUrl).toBeUndefined();
  });
});
