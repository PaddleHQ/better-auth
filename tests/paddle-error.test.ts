import { describe, expect, it } from "vitest";
import { toApiError } from "../src/paddle-error";
import { createTestAuth } from "./helpers/test-auth";

function paddleError(code: string, type = "request_error", retryAfter: number | null = null) {
  return { code, detail: `Paddle says ${code}.`, type, retryAfter };
}

describe("toApiError", () => {
  it.each([
    ["authentication_missing", "request_error", "INTERNAL_SERVER_ERROR"],
    ["authentication_malformed", "request_error", "INTERNAL_SERVER_ERROR"],
    ["invalid_token", "request_error", "INTERNAL_SERVER_ERROR"],
    ["forbidden", "request_error", "INTERNAL_SERVER_ERROR"],
    ["too_many_requests", "api_error", "TOO_MANY_REQUESTS"],
    ["internal_error", "api_error", "BAD_GATEWAY"],
    ["entity_not_found", "request_error", "NOT_FOUND"],
    ["invalid_field", "request_error", "UNPROCESSABLE_ENTITY"],
  ])("gives %s (%s) a %s", (code, type, status) => {
    expect(toApiError(paddleError(code, type))).toMatchObject({
      status,
      body: { code, message: `Paddle says ${code}.` },
    });
  });

  it("passes on Paddle's Retry-After for a rate limit", () => {
    expect(toApiError(paddleError("too_many_requests", "api_error", 30))).toMatchObject({
      headers: { "Retry-After": "30" },
    });
  });

  it("returns anything that isn't a Paddle API error untouched", () => {
    const networkError = new TypeError("fetch failed");
    expect(toApiError(networkError)).toBe(networkError);
  });
});

describe("a rate-limited Paddle call", () => {
  it("responds 429 with Paddle's Retry-After header", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    mock.customerPortalSessions.create.mockRejectedValueOnce(paddleError("too_many_requests", "api_error", 30));
    const requestHeaders = new Headers(headers);
    requestHeaders.set("content-type", "application/json");
    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/paddle/portal", { method: "POST", headers: requestHeaders, body: "{}" }),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(await res.json()).toMatchObject({ code: "too_many_requests" });
  });
});
