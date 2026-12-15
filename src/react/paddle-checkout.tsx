import { useEffect, useRef, useState } from "react";
import { getTransactionIdFromUrl } from "./url";
import { usePaddleCheckout, type UsePaddleCheckoutOptions } from "./use-paddle-checkout";

export interface PaddleCheckoutProps extends UsePaddleCheckoutOptions {
  /** Query param carrying the transaction id. Must match the server plugin's checkoutParam. Default "txn". */
  paramName?: string;
  /** Rendered when the URL has no transaction id. */
  fallback?: React.ReactNode;
}

export function PaddleCheckout({ paramName, fallback, ...options }: PaddleCheckoutProps) {
  const { open, status } = usePaddleCheckout(options);
  const opened = useRef(false);
  // The transaction id can only be read from window.location on the client,
  // so it's resolved in an effect (not during render) and starts unresolved.
  // That keeps the server-rendered markup and the first client render
  // identical — reading window.location.search during render, even behind an
  // SSR branch, produces a different first paint on the client and triggers a
  // React hydration mismatch.
  const [transactionId, setTransactionId] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    setTransactionId(getTransactionIdFromUrl(window.location.search, paramName));
    setChecked(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramName]);

  useEffect(() => {
    if (transactionId && !opened.current) {
      opened.current = true;
      void open(transactionId);
    }
  }, [transactionId, open]);

  if (checked && !transactionId) {
    return <>{fallback ?? <p>No transaction to check out. Start from the pricing page.</p>}</>;
  }
  if (options.displayMode === "inline") {
    return <div className={options.frameTarget ?? "paddle-checkout-frame"} data-status={status} />;
  }
  // The overlay draws itself over the page, so there's nothing to render once a transaction id is
  // found. Before the URL is checked, the server render and first client render must match.
  return null;
}
