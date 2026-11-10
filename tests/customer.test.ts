import { describe, expect, it, vi } from "vitest";
import { getOrCreatePaddleCustomer } from "../src/customer";
import { createMockPaddle } from "./helpers/mock-paddle";

function fakeAdapter() {
  return { update: vi.fn(async () => null) } as any;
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

  it("falls back to email lookup when create conflicts", async () => {
    const { paddle, mock } = createMockPaddle();
    mock.customers.create.mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "customer_already_exists" }));
    const adapter = fakeAdapter();
    const onCustomerCreate = vi.fn();
    const id = await getOrCreatePaddleCustomer({
      options: opts(paddle, { onCustomerCreate }),
      adapter,
      user: baseUser,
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

  it("rethrows the original conflict error when no existing customer is found by email", async () => {
    const { paddle, mock } = createMockPaddle();
    const conflictError = Object.assign(new Error("conflict"), { code: "customer_already_exists" });
    mock.customers.create.mockRejectedValueOnce(conflictError);
    mock.customers.list.mockReturnValueOnce({
      async *[Symbol.asyncIterator]() {},
    });
    const adapter = fakeAdapter();
    await expect(
      getOrCreatePaddleCustomer({ options: opts(paddle), adapter, user: baseUser }),
    ).rejects.toBe(conflictError);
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
