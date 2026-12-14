// esbuild keeps this at the top of dist/react/index.js, so a Server Component can render PaddleCheckout.
"use client";

export { PaddleCheckout, type PaddleCheckoutProps } from "./paddle-checkout";
export { usePaddleCheckout, type UsePaddleCheckoutOptions, type CheckoutStatus } from "./use-paddle-checkout";
export { getTransactionIdFromUrl } from "./url";
