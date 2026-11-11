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

describe("customer email sync", () => {
  it("updates the Paddle customer's email when the user changes their email", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    await auth.api.changeEmail({ body: { newEmail: "new@example.com" }, headers });
    expect(db.user[0].email).toBe("new@example.com");
    expect(mock.customers.update).toHaveBeenCalledWith("ctm_new", { email: "new@example.com" });
  });

  it("leaves the Paddle customer alone when a user update keeps the same email", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    await auth.api.updateUser({ body: { name: "Jed P" }, headers });
    expect(db.user[0].name).toBe("Jed P");
    expect(mock.customers.get).toHaveBeenCalledWith("ctm_new");
    expect(mock.customers.update).not.toHaveBeenCalled();
  });

  it("makes no Paddle call for a user who has no Paddle customer", async () => {
    const { auth, mock, signUp } = createTestAuth({ createCustomerOnSignUp: false });
    const { headers } = await signUp();
    await auth.api.changeEmail({ body: { newEmail: "new@example.com" }, headers });
    expect(mock.customers.get).not.toHaveBeenCalled();
    expect(mock.customers.update).not.toHaveBeenCalled();
  });

  it("keeps the user's new email when Paddle rejects the update", async () => {
    const { auth, db, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    mock.customers.update.mockRejectedValueOnce({ code: "customer_already_exists" });
    await auth.api.changeEmail({ body: { newEmail: "taken@example.com" }, headers });
    expect(mock.customers.update).toHaveBeenCalledOnce();
    expect(db.user[0].email).toBe("taken@example.com");
  });
});
