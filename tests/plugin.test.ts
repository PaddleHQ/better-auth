import { describe, expect, it } from "vitest";
import { createTestAuth } from "./helpers/test-auth";

describe("paddle plugin", () => {
  it("creates a Paddle customer on signup and stores the id on the user", async () => {
    const { db, mock, signUp } = createTestAuth();
    await signUp();
    expect(mock.customers.create).toHaveBeenCalledOnce();
    expect(db.user[0].paddleCustomerId).toBe("ctm_new");
  });

  it("skips customer creation when createCustomerOnSignUp is false", async () => {
    const { db, mock, signUp } = createTestAuth({ createCustomerOnSignUp: false });
    await signUp();
    expect(mock.customers.create).not.toHaveBeenCalled();
    expect(db.user[0].paddleCustomerId).toBeFalsy();
  });

  it("does not break signup when Paddle customer creation fails", async () => {
    const { db, mock, signUp } = createTestAuth();
    mock.customers.create.mockRejectedValueOnce(new Error("paddle is down"));
    const { user } = await signUp();
    expect(user.email).toBe("jed@example.com");
    expect(db.user).toHaveLength(1);
    expect(db.user[0].paddleCustomerId).toBeFalsy();
  });
});
