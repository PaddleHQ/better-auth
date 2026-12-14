import { describe, expect, it } from "vitest";
import { createTestAuth } from "./helpers/test-auth";
import { page, transaction } from "./helpers/mock-paddle";

describe("transaction list", () => {
  it("lists the signed-in customer's paid and completed transactions, newest first", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    mock.transactions.list.mockReturnValueOnce(page([transaction({ id: "txn_2" }), transaction({ id: "txn_1" })]));
    const res = await auth.api.paddleTransactionList({ headers, query: {} });
    expect(mock.transactions.list).toHaveBeenCalledWith({
      customerId: ["ctm_new"],
      status: ["paid", "completed"],
      orderBy: "billed_at[DESC]",
    });
    expect(res.nextCursor).toBeNull();
    expect(res.transactions.map((t) => t.id)).toEqual(["txn_2", "txn_1"]);
    expect(res.transactions[0]).toEqual({
      id: "txn_2",
      status: "completed",
      origin: "subscription_recurring",
      subscriptionId: "sub_1",
      invoiceNumber: "325-10001",
      currencyCode: "GBP",
      total: "747",
      billedAt: "2026-11-09T14:57:44.360213Z",
      createdAt: "2026-11-09T14:57:40.000000Z",
    });
  });

  it("pages with the last id as the cursor", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    mock.transactions.list.mockReturnValueOnce(page([transaction({ id: "txn_3" }), transaction({ id: "txn_2" })], true));
    const first = await auth.api.paddleTransactionList({ headers, query: { perPage: 2 } });
    expect(first.nextCursor).toBe("txn_2");

    mock.transactions.list.mockReturnValueOnce(page([transaction({ id: "txn_1" })]));
    const second = await auth.api.paddleTransactionList({ headers, query: { perPage: 2, cursor: "txn_2" } });
    expect(mock.transactions.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ perPage: 2, after: "txn_2" }),
    );
    expect(second.nextCursor).toBeNull();
  });

  it("returns an empty list without calling Paddle when the user has no Paddle customer", async () => {
    const { auth, mock, signUp } = createTestAuth({ createCustomerOnSignUp: false });
    const { headers } = await signUp();
    const res = await auth.api.paddleTransactionList({ headers, query: {} });
    expect(res).toEqual({ transactions: [], nextCursor: null });
    expect(mock.transactions.list).not.toHaveBeenCalled();
  });

  it("requires a session", async () => {
    const { auth } = createTestAuth();
    await expect(auth.api.paddleTransactionList({ headers: new Headers(), query: {} })).rejects.toMatchObject({
      status: "UNAUTHORIZED",
    });
  });
});

describe("transaction invoice", () => {
  it("returns a fresh invoice URL for the user's own completed transaction", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    const res = await auth.api.paddleTransactionInvoice({ headers, body: { transactionId: "txn_1" } });
    expect(mock.transactions.get).toHaveBeenCalledWith("txn_1");
    expect(mock.transactions.getInvoicePDF).toHaveBeenCalledWith("txn_1", {});
    expect(res).toEqual({ url: "https://invoices.paddle.example/txn.pdf" });
  });

  it("passes disposition through", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    await auth.api.paddleTransactionInvoice({ headers, body: { transactionId: "txn_1", disposition: "inline" } });
    expect(mock.transactions.getInvoicePDF).toHaveBeenCalledWith("txn_1", { disposition: "inline" });
  });

  it("404s on another customer's transaction without fetching its invoice", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    mock.transactions.get.mockResolvedValueOnce(transaction({ customerId: "ctm_someone_else" }));
    await expect(
      auth.api.paddleTransactionInvoice({ headers, body: { transactionId: "txn_1" } }),
    ).rejects.toMatchObject({ status: "NOT_FOUND" });
    expect(mock.transactions.getInvoicePDF).not.toHaveBeenCalled();
  });

  it("gives an unknown transaction id the same 404 as someone else's", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    mock.transactions.get.mockRejectedValueOnce({ code: "entity_not_found", detail: "Entity txn_x not found", type: "request_error" });
    await expect(
      auth.api.paddleTransactionInvoice({ headers, body: { transactionId: "txn_x" } }),
    ).rejects.toMatchObject({
      status: "NOT_FOUND",
      body: expect.objectContaining({ message: "Transaction not found", code: "TRANSACTION_NOT_FOUND" }),
    });
  });

  it("404s when the user has no Paddle customer", async () => {
    const { auth, mock, signUp } = createTestAuth({ createCustomerOnSignUp: false });
    const { headers } = await signUp();
    await expect(
      auth.api.paddleTransactionInvoice({ headers, body: { transactionId: "txn_1" } }),
    ).rejects.toMatchObject({ status: "NOT_FOUND" });
    expect(mock.transactions.get).not.toHaveBeenCalled();
  });

  it("400s when the transaction has no invoice yet", async () => {
    const { auth, mock, signUp } = createTestAuth();
    const { headers } = await signUp();
    mock.transactions.get.mockResolvedValueOnce(transaction({ status: "paid", invoiceNumber: null }));
    await expect(
      auth.api.paddleTransactionInvoice({ headers, body: { transactionId: "txn_1" } }),
    ).rejects.toMatchObject({ status: "BAD_REQUEST", body: expect.objectContaining({ code: "INVOICE_NOT_READY" }) });
    expect(mock.transactions.getInvoicePDF).not.toHaveBeenCalled();
  });
});
