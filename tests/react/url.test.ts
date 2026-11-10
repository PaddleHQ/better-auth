import { describe, expect, it } from "vitest";
import { getTransactionIdFromUrl } from "../../src/react/url";

describe("getTransactionIdFromUrl", () => {
  it("reads the default txn param", () => {
    expect(getTransactionIdFromUrl("?txn=txn_123")).toBe("txn_123");
  });
  it("supports custom param names", () => {
    expect(getTransactionIdFromUrl("?transaction_id=txn_9", "transaction_id")).toBe("txn_9");
  });
  it("returns null when absent or malformed", () => {
    expect(getTransactionIdFromUrl("")).toBeNull();
    expect(getTransactionIdFromUrl("?txn=")).toBeNull();
    expect(getTransactionIdFromUrl("?txn=not-a-txn-id")).toBeNull();
  });
});
