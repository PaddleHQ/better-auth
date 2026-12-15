import { describe, expect, it, vi } from "vitest";
import { getOrCreatePaddleCustomer } from "../src/customer";
import { createMockPaddle } from "./helpers/mock-paddle";

function fakeAdapter(holder: { id: string } | null = null) {
  return { update: vi.fn(async () => null), findOne: vi.fn(async () => holder) } as any;
}

/** Makes the next customers.create conflict, with `existing` as the customer Paddle already has for the email. */
function conflictWith(mock: Record<string, any>, existing: { id: string; customData?: Record<string, unknown> | null }) {
  mock.customers.create.mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "customer_already_exists" }));
  mock.customers.list.mockReturnValueOnce({
    async *[Symbol.asyncIterator]() {
      yield existing;
    },
  });
}
const baseUser = { id: "user_1", email: "jed@example.com", name: "Jed" } as any;

function opts(paddle: any, extra: Partial<any> = {}) {
  return { paddleClient: paddle, webhookSecret: "s", checkoutPage: "/checkout", ...extra } as any;
}

describe("getOrCreatePaddleCustomer", () => {
  it("returns the stored id without calling Paddle", async () => {
    const { paddle, mock } = createMockPaddle();
    const id = await getOrCreatePaddleCustomer({
      options: opts(paddle),
      adapter: fakeAdapter(),
      user: { ...baseUser, paddleCustomerId: "ctm_stored" },
    });
    expect(id).toBe("ctm_stored");
    expect(mock.customers.create).not.toHaveBeenCalled();
  });

  it("creates a customer with custom_data.userId and persists the id on the user", async () => {
    const { paddle, mock } = createMockPaddle();
    const adapter = fakeAdapter();
    const id = await getOrCreatePaddleCustomer({ options: opts(paddle), adapter, user: baseUser });
    expect(id).toBe("ctm_new");
    expect(mock.customers.create).toHaveBeenCalledWith(
      expect.objectContaining({ email: "jed@example.com", customData: expect.objectContaining({ userId: "user_1" }) }),
    );
    expect(adapter.update).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "user",
        update: { paddleCustomerId: "ctm_new" },
        where: [{ field: "id", value: "user_1" }],
      }),
    );
  });

  it("links the existing customer when create conflicts and the email is verified", async () => {
    const { paddle, mock } = createMockPaddle();
    mock.customers.create.mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "customer_already_exists" }));
    const adapter = fakeAdapter();
    const onCustomerCreate = vi.fn();
    const id = await getOrCreatePaddleCustomer({
      options: opts(paddle, { onCustomerCreate }),
      adapter,
      user: { ...baseUser, emailVerified: true },
    });
    expect(id).toBe("ctm_existing");
    expect(adapter.update).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "user",
        update: { paddleCustomerId: "ctm_existing" },
        where: [{ field: "id", value: "user_1" }],
      }),
    );
    expect(onCustomerCreate).not.toHaveBeenCalled();
  });

  it("refuses to link an existing customer while the email is unverified", async () => {
    const { paddle, mock } = createMockPaddle();
    conflictWith(mock, { id: "ctm_existing", customData: null });
    const adapter = fakeAdapter();
    await expect(
      getOrCreatePaddleCustomer({ options: opts(paddle), adapter, user: { ...baseUser, emailVerified: false } }),
    ).rejects.toMatchObject({
      status: "FORBIDDEN",
      body: expect.objectContaining({ code: "EMAIL_VERIFICATION_REQUIRED" }),
    });
    expect(adapter.update).not.toHaveBeenCalled();
  });

  it("refuses to link a customer another user already holds, even with a verified email", async () => {
    const { paddle, mock } = createMockPaddle();
    conflictWith(mock, { id: "ctm_existing", customData: null });
    const adapter = fakeAdapter({ id: "user_2" });
    await expect(
      getOrCreatePaddleCustomer({ options: opts(paddle), adapter, user: { ...baseUser, emailVerified: true } }),
    ).rejects.toMatchObject({
      status: "FORBIDDEN",
      body: expect.objectContaining({ code: "CUSTOMER_HELD_BY_ANOTHER_USER" }),
    });
    expect(adapter.findOne).toHaveBeenCalledWith({
      model: "user",
      where: [{ field: "paddleCustomerId", value: "ctm_existing" }],
    });
    expect(adapter.update).not.toHaveBeenCalled();
  });

  it("links a customer already tagged with this user's id without a verified email", async () => {
    const { paddle, mock } = createMockPaddle();
    conflictWith(mock, { id: "ctm_mine", customData: { userId: "user_1" } });
    const id = await getOrCreatePaddleCustomer({
      options: opts(paddle),
      adapter: fakeAdapter(),
      user: { ...baseUser, emailVerified: false },
    });
    expect(id).toBe("ctm_mine");
  });

  it("returns the customer this user already holds when the session copy is stale", async () => {
    const { paddle, mock } = createMockPaddle();
    conflictWith(mock, { id: "ctm_held", customData: null });
    const id = await getOrCreatePaddleCustomer({
      options: opts(paddle),
      adapter: fakeAdapter({ id: "user_1" }),
      user: { ...baseUser, emailVerified: false },
    });
    expect(id).toBe("ctm_held");
  });

  it("rethrows non-conflict errors without falling back to email lookup", async () => {
    const { paddle, mock } = createMockPaddle();
    const networkError = Object.assign(new Error("network"), { code: "internal_error" });
    mock.customers.create.mockRejectedValueOnce(networkError);
    const adapter = fakeAdapter();
    await expect(
      getOrCreatePaddleCustomer({ options: opts(paddle), adapter, user: baseUser }),
    ).rejects.toBe(networkError);
    expect(adapter.update).not.toHaveBeenCalled();
  });

  it("turns a Paddle API error from customers.create into a 4xx with Paddle's code", async () => {
    const { paddle, mock } = createMockPaddle();
    mock.customers.create.mockRejectedValueOnce({
      code: "invalid_field",
      detail: "Invalid request.",
      type: "request_error",
    });
    await expect(
      getOrCreatePaddleCustomer({ options: opts(paddle), adapter: fakeAdapter(), user: baseUser }),
    ).rejects.toMatchObject({ status: "UNPROCESSABLE_ENTITY", body: { code: "invalid_field" } });
  });

  it("turns a Paddle API error from the email lookup into a 4xx with Paddle's code", async () => {
    const { paddle, mock } = createMockPaddle();
    mock.customers.create.mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "customer_already_exists" }));
    mock.customers.list.mockReturnValueOnce({
      async *[Symbol.asyncIterator]() {
        throw { code: "forbidden", detail: "Not allowed.", type: "request_error" };
      },
    });
    await expect(
      getOrCreatePaddleCustomer({ options: opts(paddle), adapter: fakeAdapter(), user: baseUser }),
    ).rejects.toMatchObject({ status: "INTERNAL_SERVER_ERROR", body: { code: "forbidden" } });
  });

  it("passes on Paddle's conflict as a 422 when no existing customer is found by email", async () => {
    const { paddle, mock } = createMockPaddle();
    mock.customers.create.mockRejectedValueOnce({
      code: "customer_already_exists",
      detail: "Customer already exists.",
      type: "request_error",
    });
    mock.customers.list.mockReturnValueOnce({
      async *[Symbol.asyncIterator]() {},
    });
    const adapter = fakeAdapter();
    await expect(
      getOrCreatePaddleCustomer({ options: opts(paddle), adapter, user: baseUser }),
    ).rejects.toMatchObject({ status: "UNPROCESSABLE_ENTITY", body: { code: "customer_already_exists" } });
    expect(adapter.update).not.toHaveBeenCalled();
  });

  it("merges getCustomerCreateParams and fires onCustomerCreate", async () => {
    const { paddle, mock } = createMockPaddle();
    const onCustomerCreate = vi.fn();
    await getOrCreatePaddleCustomer({
      options: opts(paddle, {
        getCustomerCreateParams: async () => ({ customData: { source: "app" } }),
        onCustomerCreate,
      }),
      adapter: fakeAdapter(),
      user: baseUser,
    });
    expect(mock.customers.create).toHaveBeenCalledWith(
      expect.objectContaining({ customData: expect.objectContaining({ source: "app", userId: "user_1" }) }),
    );
    expect(onCustomerCreate).toHaveBeenCalledWith({ user: baseUser, customerId: "ctm_new" });
  });
});
