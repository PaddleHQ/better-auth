import { describe, expect, it } from "vitest";
import { createAuthClient } from "better-auth/client";
import { paddleClient } from "../src/client";

describe("paddleClient", () => {
  it("declares the plugin id and POST path methods", () => {
    const plugin = paddleClient();
    expect(plugin.id).toBe("paddle");
    expect(plugin.pathMethods).toMatchObject({
      "/paddle/checkout": "POST",
      "/paddle/subscription/cancel": "POST",
      "/paddle/subscription/restore": "POST",
      "/paddle/subscription/update": "POST",
      "/paddle/portal": "POST",
    });
  });

  // Note: better-auth's client proxy returns a function-shaped Proxy for ANY
  // key access (e.g. `client.paddle.nonsense.whatever` is also "typeof ===
  // function"), so `typeof client.paddle.checkout === "function"` style
  // assertions verify nothing about actual wiring. Instead, dispatch real
  // calls through a mocked fetch implementation and assert on the resulting
  // request path and HTTP method.
  it("routes paddle actions to the right endpoints", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const client = createAuthClient({
      baseURL: "http://localhost:3000",
      plugins: [paddleClient()],
      fetchOptions: {
        customFetchImpl: async (url, init) => {
          calls.push({ url: String(url), init });
          return new Response(JSON.stringify({}), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    });

    await client.paddle.checkout({ plan: "pro" });
    expect(calls[0].url).toContain("/paddle/checkout");
    expect(calls[0].init?.method).toBe("POST");

    await client.paddle.subscription.list();
    expect(calls[1].url).toContain("/paddle/subscription/list");
    expect(calls[1].init?.method ?? "GET").toBe("GET");

    await client.paddle.portal({});
    expect(calls[2].url).toContain("/paddle/portal");
    expect(calls[2].init?.method).toBe("POST");
  });
});
