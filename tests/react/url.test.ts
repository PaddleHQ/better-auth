import { describe, expect, it } from "vitest";
import { getTransactionIdFromUrl } from "../../src/react/url";

describe("getTransactionIdFromUrl", () => {
  it("reads the default txn param", () => {
    expect(getTransactionIdFromUrl("?txn=txn_123")).toBe("txn_123");
  });
  it("supports custom param names", () => {
    expect(getTransactionIdFromUrl("?transaction_id=txn_9", "transaction_id")).toBe("txn_9");
  });
  it("reads _ptxn, the param Paddle's payment links use", () => {
    expect(getTransactionIdFromUrl("?_ptxn=txn_456")).toBe("txn_456");
  });
  it("prefers _ptxn over the configured param, since Paddle.js opens _ptxn itself", () => {
    expect(getTransactionIdFromUrl("?txn=txn_123&_ptxn=txn_456")).toBe("txn_456");
  });
  it("returns null when absent or malformed", () => {
    expect(getTransactionIdFromUrl("")).toBeNull();
    expect(getTransactionIdFromUrl("?txn=")).toBeNull();
    expect(getTransactionIdFromUrl("?txn=not-a-txn-id")).toBeNull();
  });
});
