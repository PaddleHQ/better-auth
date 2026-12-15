// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, waitFor, act } from "@testing-library/react";
import React, { useState } from "react";

const open = vi.fn();
vi.mock("@paddle/paddle-js", () => ({
  initializePaddle: vi.fn(async () => ({ Checkout: { open } })),
}));

import { initializePaddle } from "@paddle/paddle-js";
import { PaddleCheckout } from "../../src/react/paddle-checkout";
import { usePaddleCheckout } from "../../src/react/use-paddle-checkout";

describe("<PaddleCheckout />", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, "", "/checkout?txn=txn_abc123");
  });

  it("initializes Paddle.js and opens the checkout for the txn param", async () => {
    render(<PaddleCheckout clientToken="test_token" environment="sandbox" />);
    await waitFor(() => {
      expect(initializePaddle).toHaveBeenCalledWith(
        expect.objectContaining({ token: "test_token", environment: "sandbox" }),
      );
      expect(open).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionId: "txn_abc123",
          settings: expect.objectContaining({ displayMode: "overlay" }),
        }),
      );
    });
  });

  it.each([
    ["test_token", "sandbox"],
    ["live_token", "production"],
  ])("picks the environment from a %s when none is passed", async (clientToken, environment) => {
    render(<PaddleCheckout clientToken={clientToken} />);
    await waitFor(() => {
      expect(initializePaddle).toHaveBeenCalledWith(expect.objectContaining({ environment }));
    });
  });

  it("uses the environment passed over the one the token implies", async () => {
    render(<PaddleCheckout clientToken="test_token" environment="production" />);
    await waitFor(() => {
      expect(initializePaddle).toHaveBeenCalledWith(expect.objectContaining({ environment: "production" }));
    });
  });

  it("renders a frame container and passes frameTarget in inline mode", async () => {
    const { container } = render(
      <PaddleCheckout clientToken="test_token" displayMode="inline" />,
    );
    expect(container.querySelector(".paddle-checkout-frame")).not.toBeNull();
    await waitFor(() => {
      expect(open).toHaveBeenCalledWith(
        expect.objectContaining({
          settings: expect.objectContaining({
            displayMode: "inline",
            frameTarget: "paddle-checkout-frame",
            frameInitialHeight: 450,
          }),
        }),
      );
    });
  });

  it("renders an error state when no transaction id is present", async () => {
    window.history.replaceState({}, "", "/checkout");
    // The fallback is resolved in an effect (not during render) so the server
    // render and first client render agree — it only appears once the URL
    // check has actually run, hence findByText rather than a synchronous
    // assertion.
    const { findByText } = render(<PaddleCheckout clientToken="test_token" />);
    expect(await findByText(/no transaction/i)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });

  it("renders the fallback instead of an empty frame in inline mode when no transaction id is present", async () => {
    window.history.replaceState({}, "", "/checkout");
    const { container, findByText } = render(
      <PaddleCheckout clientToken="test_token" displayMode="inline" fallback={<p>Pick a plan first</p>} />,
    );
    expect(await findByText("Pick a plan first")).toBeTruthy();
    expect(container.querySelector(".paddle-checkout-frame")).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it("lets Paddle.js open a _ptxn transaction itself, with the component's settings", async () => {
    window.history.replaceState({}, "", "/checkout?_ptxn=txn_ptxn1");
    const { container } = render(
      <PaddleCheckout clientToken="test_token" displayMode="inline" theme="dark" />,
    );
    await waitFor(() => {
      expect(initializePaddle).toHaveBeenCalledWith(
        expect.objectContaining({
          checkout: {
            settings: expect.objectContaining({
              displayMode: "inline",
              theme: "dark",
              frameTarget: "paddle-checkout-frame",
            }),
          },
        }),
      );
    });
    expect(open).not.toHaveBeenCalled();
    expect(container.querySelector(".paddle-checkout-frame")).not.toBeNull();
  });

  it("opens a _ptxn transaction itself when Paddle.js was already initialized on the page", async () => {
    // Once Paddle.js is initialized, the loader calls Paddle.Update, which doesn't open _ptxn.
    vi.stubGlobal("PaddleBillingV1", { Initialized: true });
    window.history.replaceState({}, "", "/checkout?_ptxn=txn_ptxn1");
    try {
      render(<PaddleCheckout clientToken="test_token" />);
      await waitFor(() => {
        expect(open).toHaveBeenCalledWith(expect.objectContaining({ transactionId: "txn_ptxn1" }));
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("usePaddleCheckout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("opens a transaction that isn't the page's _ptxn after Paddle.js initializes", async () => {
    window.history.replaceState({}, "", "/billing?_ptxn=txn_other");
    let openCheckout: ((transactionId: string) => Promise<void>) | undefined;
    function Harness() {
      openCheckout = usePaddleCheckout({ clientToken: "test_token" }).open;
      return null;
    }
    render(<Harness />);
    await act(() => openCheckout!("txn_mine"));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ transactionId: "txn_mine" }));
  });

  it("keeps a referentially stable `open` function identity across re-renders", async () => {
    const fns: Array<(transactionId: string) => Promise<void>> = [];

    function Harness() {
      const [, setTick] = useState(0);
      const { open } = usePaddleCheckout({ clientToken: "test_token", environment: "sandbox" });
      fns.push(open);
      return (
        <button type="button" onClick={() => setTick((t) => t + 1)}>
          bump
        </button>
      );
    }

    const { getByRole } = render(<Harness />);
    act(() => {
      getByRole("button").click();
    });

    expect(fns.length).toBeGreaterThanOrEqual(2);
    expect(fns[0]).toBe(fns[1]);
  });
});
