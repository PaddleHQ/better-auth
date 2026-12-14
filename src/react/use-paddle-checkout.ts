import { useCallback, useRef, useState } from "react";
import { initializePaddle, type Paddle, type PaddleEventData } from "@paddle/paddle-js";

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
      if (!paddleRef.current) {
        paddleRef.current =
          (await initializePaddle({
            token: opts.clientToken,
            environment: opts.environment ?? environmentForToken(opts.clientToken),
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
      paddleRef.current.Checkout.open({
        transactionId,
        settings: {
          displayMode: opts.displayMode ?? "overlay",
          theme: opts.theme,
          ...(opts.displayMode === "inline"
            ? {
                frameTarget: opts.frameTarget ?? "paddle-checkout-frame",
                frameInitialHeight: 450,
                frameStyle:
                  "width: 100%; min-width: 312px; background-color: transparent; border: none;",
              }
            : {}),
        },
      });
      setStatus("open");
    } catch (error) {
      setStatus("error");
      optionsRef.current.onError?.(error);
    }
  }, []);

  return { open, status };
}
