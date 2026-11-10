export function getTransactionIdFromUrl(search: string, paramName = "txn"): string | null {
  const value = new URLSearchParams(search).get(paramName);
  return value && /^txn_[a-z0-9]+$/i.test(value) ? value : null;
}
