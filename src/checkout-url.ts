export function buildCheckoutUrl(args: {
  checkoutPage: string;
  checkoutParam?: string;
  baseURL: string;
  transactionId: string;
}): string {
  const origin = new URL(args.baseURL).origin;
  const url = new URL(args.checkoutPage, origin);
  url.searchParams.set(args.checkoutParam ?? "txn", args.transactionId);
  return url.toString();
}
