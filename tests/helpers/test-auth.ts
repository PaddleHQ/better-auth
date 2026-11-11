import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { paddle } from "../../src/index";
import type { PaddleOptions } from "../../src/types";
import { createMockPaddle } from "./mock-paddle";

export function createTestAuth(overrides: Partial<PaddleOptions> = {}) {
  const { paddle: paddleSdk, mock } = createMockPaddle();
  const db: Record<string, any[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    subscription: [],
  };
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "better-auth-test-secret",
    emailAndPassword: { enabled: true },
    user: { changeEmail: { enabled: true, updateEmailWithoutVerification: true } },
    database: withUniqueSubscriptions(memoryAdapter(db), db),
    plugins: [
      paddle({
        paddleClient: paddleSdk,
        webhookSecret: "pdl_ntfset_test",
        checkoutPage: "/checkout",
        subscription: {
          enabled: true,
          plans: [{ name: "pro", priceId: "pri_monthly", annualPriceId: "pri_annual" }],
        },
        ...overrides,
      }),
    ],
  });

  async function signUp(email = "jed@example.com") {
    const res = await auth.api.signUpEmail({
      body: { email, password: "password-123", name: "Jed" },
      returnHeaders: true,
    });
    const cookie = res.headers.get("set-cookie") ?? "";
    return { user: res.response.user, cookie, headers: new Headers({ cookie }) };
  }

  return { auth, db, mock, signUp };
}

/** The memory adapter enforces no constraints; mirror the schema's `unique: true` like a real SQL database would. */
function withUniqueSubscriptions(
  database: ReturnType<typeof memoryAdapter>,
  db: Record<string, any[]>,
): ReturnType<typeof memoryAdapter> {
  return (options) => {
    const adapter = database(options);
    return {
      ...adapter,
      create: async (args: any) => {
        const id = args.data?.paddleSubscriptionId;
        if (args.model === "subscription" && db.subscription.some((r) => r.paddleSubscriptionId === id)) {
          throw new Error("duplicate key value violates unique constraint on paddleSubscriptionId");
        }
        return adapter.create(args);
      },
    };
  };
}
