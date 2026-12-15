/** Paddle's payment links carry the transaction id in this param, and Paddle.js opens it on initialize. */
export const PADDLE_TRANSACTION_PARAM = "_ptxn";

export function getTransactionIdFromUrl(search: string, paramName = "txn"): string | null {
  const params = new URLSearchParams(search);
  for (const name of [PADDLE_TRANSACTION_PARAM, paramName]) {
    const value = params.get(name);
    if (value && /^txn_[a-z0-9]+$/i.test(value)) return value;
  }
  return null;
}
