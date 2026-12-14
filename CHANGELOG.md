# Changelog

## Unreleased

- `PaddleCheckout` and `usePaddleCheckout` default `environment` to `"sandbox"` when the client token starts with `test_`. Before, leaving it out with a sandbox token broke the checkout, because Paddle.js defaults to production.
- `@paddle/better-auth/react` is marked `"use client"`, so a Server Component can import and render `PaddleCheckout` without its own `"use client"`.
- `PaddleCheckout` in inline mode renders `fallback` when the URL has no transaction id. Before, it rendered an empty frame and the page looked blank.
- `PaddleCheckout` reads `_ptxn` as well as `txn`, so your checkout page can also be your default payment link. Paddle.js opens a `_ptxn` checkout itself, so the component passes your settings to Paddle.js instead of opening it a second time.

## 0.1.1 (2026-12-03)

- `restore` and `resume` check the subscription in Paddle instead of the local table, so they work straight after `cancel` or `pause`, before the webhook arrives. Each makes one extra Paddle API call.

## 0.1.1-rc.0 (2026-11-19)

- No changes. A prerelease to test publishing from GitHub Actions.

## 0.1.0 (2026-11-18)

- Server plugin that creates Paddle transactions for checkout and redirects to your checkout page, with no default payment link required.
- `PaddleCheckout` React component and `usePaddleCheckout` hook for Paddle's overlay and inline checkout.
- Webhook handling that verifies every event and keeps a local `subscription` table in step with Paddle, including events that arrive late or out of order.
- `onGrantAccess` and `onRevokeAccess` callbacks on every status change that affects access, with an optional `revokePastDue` setting for dunning.
- Subscription management: list, change plan, preview a plan change, cancel, restore, pause and resume.
- Server-side proration billing mode, set once or decided per plan change.
- Checkout is blocked for a user who already has a subscription, unless `allowMultipleSubscriptions` is on.
- `subscription.waitFor` on the client waits for a new subscription's webhook to arrive after checkout.
- A Paddle customer for each user, created at sign-up or on first use. An existing customer with the same email is only linked when it's safe to.
- A user's changed email is synced to their Paddle customer.
- Payment history and invoice downloads, read from Paddle.
- Paddle customer portal links.
