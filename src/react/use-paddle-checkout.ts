import { useCallback, useRef, useState } from "react";
import { initializePaddle, type CheckoutSettings, type Paddle, type PaddleEventData } from "@paddle/paddle-js";
import { PADDLE_TRANSACTION_PARAM } from "./url";

export interface UsePaddleCheckoutOptions {
  clientToken: string;
  /** Default: "sandbox" for a client token that starts with `test_`, otherwise "production". */
  environment?: "sandbox" | "production";
  displayMode?: "overlay" | "inline";
  theme?: "light" | "dark";
  frameTarget?: string;
  onCompleted?: (data: unknown) => void;
  onError?: (data: unknown) => void;
  onClosed?: () => void;
}

// Paddle.js defaults to production, and a sandbox client token only works in sandbox.
function environmentForToken(clientToken: string): "sandbox" | "production" {
  return clientToken.startsWith("test_") ? "sandbox" : "production";
}

function checkoutSettings(opts: UsePaddleCheckoutOptions): CheckoutSettings {
  const displayMode = opts.displayMode ?? "overlay";
  if (displayMode === "overlay") return { displayMode, theme: opts.theme };
  return {
    displayMode,
    theme: opts.theme,
    frameTarget: opts.frameTarget ?? "paddle-checkout-frame",
    frameInitialHeight: 450,
    frameStyle: "width: 100%; min-width: 312px; background-color: transparent; border: none;",
  };
}

/** `PaddleBillingV1` is the global that Paddle.js sets and the loader reads for Paddle Billing. */
function isPaddleInitialized(): boolean {
  return (window as { PaddleBillingV1?: Paddle }).PaddleBillingV1?.Initialized === true;
}

export type CheckoutStatus = "idle" | "loading" | "open" | "completed" | "error";

export function usePaddleCheckout(options: UsePaddleCheckoutOptions) {
  const paddleRef = useRef<Paddle | null>(null);
  const [status, setStatus] = useState<CheckoutStatus>("idle");

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const open = useCallback(async (transactionId: string) => {
    setStatus("loading");
    try {
      const opts = optionsRef.current;
      const settings = checkoutSettings(opts);
      let openedOnInitialize = false;
      if (!paddleRef.current) {
        // Paddle.Initialize opens the page's _ptxn checkout itself, so opening it again would show it twice.
        // The loader calls Initialize only once per page, and Update after that, which opens nothing.
        openedOnInitialize =
          !isPaddleInitialized() &&
          new URLSearchParams(window.location.search).get(PADDLE_TRANSACTION_PARAM) === transactionId;
        paddleRef.current =
          (await initializePaddle({
            token: opts.clientToken,
            environment: opts.environment ?? environmentForToken(opts.clientToken),
            checkout: { settings },
            eventCallback: (event: PaddleEventData) => {
              if (event.name === "checkout.completed") {
                setStatus("completed");
                optionsRef.current.onCompleted?.(event.data);
              } else if (event.name === "checkout.error") {
                setStatus("error");
                optionsRef.current.onError?.(event.data);
              } else if (event.name === "checkout.closed") {
                optionsRef.current.onClosed?.();
              }
            },
          })) ?? null;
      }
      if (!paddleRef.current) throw new Error("Failed to initialize Paddle.js");
      if (!openedOnInitialize) paddleRef.current.Checkout.open({ transactionId, settings });
      setStatus("open");
    } catch (error) {
      setStatus("error");
      optionsRef.current.onError?.(error);
    }
  }, []);

  return { open, status };
}
