# @paddle/better-auth

Paddle Billing plugin for [Better Auth](https://better-auth.com). Webhook-driven local subscription
state, server-created transactions, and a drop-in checkout component for Paddle's overlay/inline
checkout.

> Status: pre-release. APIs may change before 1.0.

## Contents

- [How it works](#how-it-works)
- [Prerequisites](#prerequisites)
- [Install](#install)
- [Server setup](#server-setup)
- [Paddle customers](#paddle-customers)
- [Client setup](#client-setup)
- [Checkout](#checkout)
- [Managing subscriptions](#managing-subscriptions)
- [Payment history and invoices](#payment-history-and-invoices)
- [Access control](#access-control)
- [Webhook events](#webhook-events)
- [Errors](#errors)
- [Options](#options)
- [Environment variables](#environment-variables)

## How it works

Paddle is the source of truth for billing; this plugin keeps a **local mirror** of each
subscription so your app can read entitlement without calling Paddle on every request.

1. A signed-in user hits checkout. The plugin creates a Paddle **transaction** server-side (tagged
   with the user id) and redirects the browser to your checkout page.
2. The `PaddleCheckout` component opens Paddle's overlay/inline checkout for that transaction.
3. Paddle processes payment and sends **webhooks**. The plugin verifies each one, reduces every
   `subscription.*` event into a row in the `subscription` table, and fires your grant/revoke and
   lifecycle callbacks.
4. Your app reads subscription state from its own database — no Paddle round-trip on the hot path.

Because state arrives via webhooks, the local row is **eventually consistent**: it can lag Paddle by
however long delivery takes.

## Prerequisites

**Products and prices must exist in Paddle before you configure the plugin.** The plugin never
creates them — it references existing Paddle **price IDs** (`pri_...`), so set them up first:

1. Create a Paddle account and switch to the **sandbox** for development.
2. In the Paddle dashboard, create a **product** for each thing you sell, then add one or more
   **prices** to it (e.g. a monthly price and an annual price for your "Pro" plan). You can also do
   this via the [Paddle API](https://developer.paddle.com/api-reference/prices/overview).
3. Copy each price's `pri_...` id — these go into `subscription.plans` (see below).
4. Set a **default payment link** under **Checkout > Checkout settings**. Paddle won't create a
   transaction without one (`transaction_default_checkout_url_not_set`). The plugin still sends
   customers to your `checkoutPage`, but Paddle uses the default link in its own emails, such as the
   one to update a payment method. Point it at your checkout page, since `PaddleCheckout` opens
   those links too (see [Checkout](#checkout)).
5. Grab your credentials (see [Environment variables](#environment-variables)): a server-side
   **API key**, a client-side **client token**, and a **webhook secret** for the notification
   destination you'll create in [Webhook events](#webhook-events).

A plan in this plugin is just a friendly name mapped to Paddle price ids:

```ts
subscription: {
  enabled: true,
  plans: [
    { name: "pro",  priceId: "pri_monthly_pro",  annualPriceId: "pri_annual_pro" },
    { name: "team", priceId: "pri_monthly_team", annualPriceId: "pri_annual_team", limits: { seats: 10 } },
  ],
}
```

`plans` may also be an **async function** returning that array (`() => Promise<PaddlePlan[]>`), which
is useful if you load prices from Paddle or your own store at startup rather than hard-coding ids.
Either way, the ids must already exist in Paddle. `limits` is an optional free-form bag you can read
back off the resolved plan for your own entitlement logic.

## Install

```bash
pnpm add @paddle/better-auth @paddle/paddle-node-sdk
# for the React checkout component:
pnpm add @paddle/paddle-js
```

`@paddle/paddle-node-sdk`, `better-auth`, and (for the React component) `@paddle/paddle-js` and
`react` are peer dependencies — install them in your app.

## Server setup

```ts
import { betterAuth } from "better-auth";
import { Paddle, Environment } from "@paddle/paddle-node-sdk";
import { paddle } from "@paddle/better-auth";

const paddleClient = new Paddle(process.env.PADDLE_API_KEY!, { environment: Environment.sandbox });

export const auth = betterAuth({
  plugins: [
    paddle({
      paddleClient,
      webhookSecret: process.env.PADDLE_WEBHOOK_SECRET!,
      checkoutPage: "/checkout", // your page that renders <PaddleCheckout />
      subscription: {
        enabled: true,
        plans: [{ name: "pro", priceId: "pri_...", annualPriceId: "pri_..." }],
      },
    }),
  ],
});
```

Run `npx auth@latest migrate` (or `generate`) to add the `subscription` table and the
`user.paddleCustomerId` column. Then point a Paddle notification destination at
`https://your-app.com/api/auth/paddle/webhook` — see [Webhook events](#webhook-events) for what to
subscribe to.

For production, construct the client with `{ environment: Environment.production }` and use your
live credentials.

## Paddle customers

Each user gets a Paddle customer at sign-up, with the id stored in `user.paddleCustomerId`. With
`createCustomerOnSignUp: false` it is created on the user's first `checkout` or `portal` call instead.
The plugin tags every customer it creates with the user's id in `custom_data.userId`.

When a user's email changes in your app, the plugin updates the email on their Paddle customer, so
Paddle's emails follow the user and the old address is free for whoever signs up with it next. The
user's name is not synced. If Paddle rejects the change, for example because another customer already
has that address, the plugin logs the error and the user's change still goes through.

### Linking an existing customer

Paddle allows one customer per email, so when Paddle already has a customer for the user's email the
plugin can't create a second one. It links the existing customer instead. Linking hands over that
customer's portal, invoices and saved payment methods, and a matching email alone doesn't prove the
user owns them: sign-up doesn't verify the address, and addresses get reused. The plugin decides in
this order:

| The existing customer | Result |
| --- | --- |
| is already stored on this user | Linked. |
| is stored on another user in your app | `403` with code `CUSTOMER_HELD_BY_ANOTHER_USER`. |
| is tagged with this user's id in `custom_data.userId` | Linked, whether or not the email is verified. |
| is none of the above, and the user's email is verified | Linked. |
| is none of the above, and the user's email is unverified | `403` with code `EMAIL_VERIFICATION_REQUIRED`. |

`checkout` and `portal` return the `403`. The sign-up hook only logs it, so sign-up itself always
succeeds and the user meets the error on their first `checkout` or `portal` call. Nothing is stored
when linking is refused, so the same call works once the cause is fixed:

```ts
const { error } = await authClient.paddle.checkout({ plan: "pro" });
if (error?.code === "EMAIL_VERIFICATION_REQUIRED") showVerifyEmailPrompt();
if (error?.code === "CUSTOMER_HELD_BY_ANOTHER_USER") showContactSupportMessage();
```

- **`EMAIL_VERIFICATION_REQUIRED`**: the user verifies their email and tries again. A user whose email
  has no existing Paddle customer never sees this. To keep unverified users from reaching checkout at
  all, turn on Better Auth's email verification (`emailVerification.sendOnSignUp` and
  `emailAndPassword.requireEmailVerification`).
- **`CUSTOMER_HELD_BY_ANOTHER_USER`**: the user can't fix this themselves. It means the other
  account's Paddle customer still has this address although the account no longer uses it, for example
  because an email change failed to reach Paddle. Update that customer's email in Paddle, and the new
  user then gets a customer of their own.

In development the unverified case shows up after a database reset: the old Paddle customer still
owns the email, so sign up with a fresh address (`you+2@example.com`) or verify the email.

## Client setup

```ts
import { createAuthClient } from "better-auth/client";
import { paddleClient } from "@paddle/better-auth/client";

export const authClient = createAuthClient({ plugins: [paddleClient()] });
```

This adds a typed `authClient.paddle.*` namespace:

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `paddle.checkout({ plan, annual?, quantity?, customData?, disableRedirect? })` | `POST /paddle/checkout` | Create a transaction and redirect to your checkout page. |
| `paddle.subscription.list()` | `GET /paddle/subscription/list` | List the current user's subscription rows. |
| `paddle.subscription.update({ plan, annual?, subscriptionId? })` | `POST /paddle/subscription/update` | Upgrade / downgrade / switch billing cycle. |
| `paddle.subscription.preview({ plan, annual?, subscriptionId? })` | `POST /paddle/subscription/preview` | Show what an `update` would charge, without making it. |
| `paddle.subscription.cancel({ subscriptionId?, effectiveFrom? })` | `POST /paddle/subscription/cancel` | Cancel a subscription. |
| `paddle.subscription.restore({ subscriptionId? })` | `POST /paddle/subscription/restore` | Undo a scheduled cancellation or pause. |
| `paddle.subscription.pause({ subscriptionId?, effectiveFrom? })` | `POST /paddle/subscription/pause` | Pause a subscription. |
| `paddle.subscription.resume({ subscriptionId?, onResume? })` | `POST /paddle/subscription/resume` | Resume a paused subscription immediately. |
| `paddle.portal({ subscriptionId? })` | `POST /paddle/portal` | Get a Paddle-hosted customer portal URL. |
| `paddle.transaction.list({ query?: { cursor?, perPage? } })` | `GET /paddle/transaction/list` | List the current user's payments, newest first. |
| `paddle.transaction.invoice({ transactionId, disposition? })` | `POST /paddle/transaction/invoice` | Get a short-lived invoice PDF URL. |

All of these except `checkout`'s redirect require an authenticated session. Where `subscriptionId`
is optional, the plugin resolves the caller's single non-canceled subscription automatically and
returns a `400` if there is more than one (pass the id explicitly in that case).

## Checkout

Kick off checkout from your pricing page:

```ts
await authClient.paddle.checkout({ plan: "pro" }); // navigates to /checkout?txn=txn_...
```

`checkout` returns a `403` when the user's email matches a Paddle customer the plugin won't link; see
[Linking an existing customer](#linking-an-existing-customer).

### One subscription per user

`checkout` returns a `400` with code `ALREADY_SUBSCRIBED` when the user already has a subscription
that isn't canceled: `active`, `trialing`, `past_due` or `paused`. A second checkout would start a
second subscription and bill the user twice. Send them to your billing page instead, and change the
plan on the existing subscription with [`subscription.update`](#upgrades-and-downgrades):

```ts
const { error } = await authClient.paddle.checkout({ plan: "team" });
if (error?.code === "ALREADY_SUBSCRIBED") router.push("/account/billing");
```

Once the subscription is `canceled`, the user can check out again. The block only applies to
`checkout`: a subscription you create in the Paddle dashboard or through the API is not stopped.

If you sell several subscriptions to the same user, turn the block off with
`subscription.allowMultipleSubscriptions: true`. The management calls then need a `subscriptionId`
whenever the user has more than one.

Better Auth's client follows the `{ url, redirect: true }` response automatically. To open checkout
on the current page instead, pass `disableRedirect: true` and hand the transaction id to
`usePaddleCheckout`:

```tsx
const { open } = usePaddleCheckout({ clientToken: process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN! });

const { data } = await authClient.paddle.checkout({ plan: "pro", disableRedirect: true });
if (data) await open(data.transactionId);
```

Then render the checkout component on your `checkoutPage`. It reads the transaction id from the URL
query param and opens Paddle checkout:

```tsx
// app/checkout/page.tsx
"use client";
import { PaddleCheckout } from "@paddle/better-auth/react";

export default function CheckoutPage() {
  return (
    <PaddleCheckout
      clientToken={process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN!}
      displayMode="inline"         // or "overlay"
      theme="light"                // or "dark"
      onCompleted={() => (window.location.href = "/welcome")}
    />
  );
}
```

`PaddleCheckout` props: `clientToken` (required), `environment` (default: `"sandbox"` for a `test_`
token, otherwise `"production"`), `displayMode`, `theme`,
`onCompleted(data)`, `fallback` (rendered when the URL has no valid transaction id), and `paramName`
(the query param carrying the transaction id — must match the server's `checkoutParam`, default
`"txn"`).

`PaddleCheckout` also reads `_ptxn`, the param Paddle puts on its payment links, and lets Paddle.js
open that checkout with your `displayMode` and `theme`. So you can set your checkout page as the
default payment link in Paddle, and the links in Paddle's emails open the same checkout.

`onCompleted` firing means the checkout UI finished — the subscription becomes readable in your
database once the webhook arrives, which is usually under a second later but not instantaneous.
Before sending the user to a page gated on that subscription, wait for it:

```ts
const { data, error } = await authClient.paddle.subscription.waitFor({ transactionId });
if (data) router.push("/pro");
else if (error.code === "TIMEOUT") showStillConfirmingMessage();
```

`waitFor` checks `subscription.list` immediately and then every `intervalMs` (default `500`) until a
row with that `paddleTransactionId` appears, returning it as `data`. It gives up after `timeoutMs`
(default `30000`) with `error.code === "TIMEOUT"`, stops at the first failed `list` call with that
call's error, and returns `error.code === "ABORTED"` if you pass a `signal` that aborts. It only reads
your database. One-off (non-subscription) purchases never create a row, so don't wait on those.

## Managing subscriptions

Read state from your own database (populated by webhooks):

```ts
const subscriptions = await authClient.paddle.subscription.list();
// each row: { plan, status, priceId, quantity, periodEnd, cancelAtPeriodEnd, ... }
```

`plan` is the name of the configured plan that owns the subscription's current price, so it follows
upgrades and downgrades. It is `null` when the price isn't in `subscription.plans`. Gate features on
`plan` (or `priceId`) as well as `status`: an `active` row only means the customer is paying for
something in your Paddle catalog.

### Upgrades and downgrades

**Yes — plan changes are supported.** There's no separate "upgrade" vs "downgrade" call: both are a
plan (price) swap via `subscription.update`. Paddle handles the proration.

```ts
// Move the user to the "team" plan.
await authClient.paddle.subscription.update({ plan: "team" });

// Switch the same plan from monthly to annual billing.
await authClient.paddle.subscription.update({ plan: "pro", annual: true });
```

The resulting `subscription.updated` webhook updates the local row and fires `onSubscriptionUpdated`.

How the change is billed is set on the server with `subscription.prorationBillingMode`, not by the
caller, because a mode like `do_not_bill` would let a user upgrade without paying. It accepts
`prorated_immediately` (default), `prorated_next_billing_period`, `full_immediately`,
`full_next_billing_period` and `do_not_bill`, or a function that picks one per change:

```ts
subscription: {
  enabled: true,
  plans,
  // Charge upgrades now; let downgrades take effect on the next bill.
  prorationBillingMode: ({ subscription, priceId }) =>
    isUpgrade(subscription.priceId, priceId) ? "prorated_immediately" : "prorated_next_billing_period",
}
```

The function receives the local `subscription` row as it is before the change, the `plan` being moved
to and its `priceId`. `isUpgrade` is yours to write: the plugin doesn't know how your prices rank.

> The update reuses the subscription's **cached quantity**, so you can't change plan *and* quantity
> in one call — do a quantity change through the Paddle API/dashboard.

### Preview a plan change

`preview` takes the same body as `update` and asks Paddle what that exact change would bill, without
making it:

```ts
const { data } = await authClient.paddle.subscription.preview({ plan: "pro", annual: true });
// {
//   subscriptionId: "sub_…",
//   currencyCode: "GBP",
//   immediate: { action: "charge", amount: "6045" }, // or "credit"; null when nothing is billed now
//   next: { amount: "7457", billedAt: "2027-11-09T15:40:54.896Z" },
// }
```

Amounts are Paddle's minor-unit strings, tax included, so `"6045"` is £60.45. Convert using the
currency's own decimal places rather than assuming two, since some currencies (JPY, KRW) have none:

```ts
function formatAmount(amount: string, currency: string) {
  const format = new Intl.NumberFormat(undefined, { style: "currency", currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(Number(amount) / 10 ** digits);
}
```

`immediate` is `null` when `subscription.prorationBillingMode` is a `*_next_billing_period` mode or
`do_not_bill`, where any proration is folded into `next`. A preview is a quote, not a reservation: call `update` with the same body to apply
it.

### Cancel and restore

```ts
// Cancel at the end of the current period (access continues until then).
await authClient.paddle.subscription.cancel(); // effectiveFrom defaults to "next_billing_period"

// Cancel right now.
await authClient.paddle.subscription.cancel({ effectiveFrom: "immediately" });

// Undo a scheduled (end-of-period) cancellation or pause before it takes effect.
await authClient.paddle.subscription.restore();
```

`restore` only works while a cancellation or pause is *scheduled*; it returns a `400` once the
subscription has actually canceled or paused, or when nothing is scheduled. It checks Paddle
rather than the local table, so it works straight after `cancel` or `pause`, before the webhook arrives.

### Pause and resume

```ts
// Pause at the end of the current period (access continues until then).
await authClient.paddle.subscription.pause(); // effectiveFrom defaults to "next_billing_period"

// Pause right now.
await authClient.paddle.subscription.pause({ effectiveFrom: "immediately" });

// Resume a paused subscription right now.
await authClient.paddle.subscription.resume();
await authClient.paddle.subscription.resume({ onResume: "continue_existing_billing_period" });
```

`resume` only works on a subscription that is actually `paused`, and returns a `400` otherwise. Like
`restore`, it checks Paddle rather than the local table. To cancel a pause that is still scheduled,
use `restore`. `onResume` is passed through to Paddle, which
defaults to `start_new_billing_period`.

Pausing revokes access and resuming grants it again, through `onRevokeAccess` / `onGrantAccess`, once
the `subscription.paused` / `subscription.resumed` webhooks arrive.

### Customer portal

For self-serve management (update payment method, cancel, view invoices) hand the user a
Paddle-hosted portal link:

```ts
const { data } = await authClient.paddle.portal({ subscriptionId: "sub_..." });
window.location.href = data.url;
// data.cancelUrl / data.updatePaymentMethodUrl are also returned when subscriptionId is passed
```

## Payment history and invoices

Payment history is read from Paddle on each request rather than stored locally, so it includes every
payment the customer has ever made, with no backfill, no table and no extra webhook events. It lists
the signed-in user's `paid` and `completed` transactions, newest first:

```ts
const { data } = await authClient.paddle.transaction.list();
// {
//   transactions: [{
//     id: "txn_…", status: "completed", origin: "subscription_recurring",
//     subscriptionId: "sub_…", invoiceNumber: "325-10001",
//     currencyCode: "GBP", total: "747", billedAt: "2026-11-09T14:57:44Z", createdAt: "…",
//   }],
//   nextCursor: "txn_…", // null on the last page
// }

const next = await authClient.paddle.transaction.list({ query: { cursor: data.nextCursor } });
```

`total` is a minor-unit string with tax included, the same as in [`preview`](#preview-a-plan-change).
`origin` says why the payment happened, for example `web` for the first checkout,
`subscription_recurring` for a renewal and `subscription_update` for a plan change.

To download an invoice:

```ts
const { data } = await authClient.paddle.transaction.invoice({ transactionId: "txn_…" });
window.location.href = data.url;
```

The URL comes from Paddle and expires, so fetch it when the user clicks rather than storing it. The
route returns a `404` for a transaction that isn't the user's (or doesn't exist), and a `400` before
the transaction has an invoice. Pass `disposition: "inline"` to open the PDF in the browser instead of
downloading it.

Each call makes a Paddle API request, so cache on your side if a page lists transactions on every load.

## Access control

The plugin fires callbacks on every access-affecting status transition — grant on
`active`/`trialing`/`resumed`, revoke on `canceled`/`paused` (and `past_due` if `revokePastDue` is
on). Use them to flip a flag, adjust entitlements, or send email:

```ts
paddle({
  // ...
  onGrantAccess: async ({ userId, subscription, reason }) => {
    await db.user.update({ where: { id: userId }, data: { plan: subscription.plan, active: true } });
  },
  onRevokeAccess: async ({ userId, reason }) => {
    await db.user.update({ where: { id: userId }, data: { active: false } });
  },
});
```

Or gate synchronously by reading the mirrored row — the `subscription` table holds `status`, `plan`,
`priceId`, `periodEnd`, `cancelAtPeriodEnd`, and trial dates, so no Paddle call is needed on a
request.

By default a `past_due` subscription **keeps** access (dunning grace period) while Paddle retries
the payment; set `revokePastDue: true` to cut access the moment a payment fails. If the retries run
out and Paddle cancels or pauses the subscription, `onRevokeAccess` fires then. With
`revokePastDue: true` access is already gone by that point, so it doesn't fire again. Make every callback
idempotent — webhooks are at-least-once.

## Webhook events

Point a Paddle [notification destination](https://developer.paddle.com/webhooks/overview) at
`https://your-app.com/api/auth/paddle/webhook`.

**Subscribe to every `subscription.*` event.** These are the only events the plugin consumes: it
reduces all of them into the local `subscription` table and fires the grant/revoke and lifecycle
callbacks. Subscribing to the whole family (rather than a hand-picked subset) keeps your state
correct — access transitions are driven by the subscription's `status`, not the event name, and it
future-proofs you against events Paddle adds later.

| Event | Why you need it |
| --- | --- |
| `subscription.created` | Creates the local row for a new subscription; fires `onSubscriptionCreated`. |
| `subscription.activated` | Trial converted or first payment taken (`status: active`) → grants access. |
| `subscription.trialing` | Subscription entered its trial (`status: trialing`) → grants access. |
| `subscription.updated` | Plan / price / quantity / scheduled-change updates; fires `onSubscriptionUpdated`. |
| `subscription.paused` | `status: paused` → revokes access. |
| `subscription.resumed` | Reactivated after a pause → re-grants access. |
| `subscription.canceled` | `status: canceled` → revokes access; fires `onSubscriptionCanceled`. |
| `subscription.past_due` | Payment failed, Paddle is retrying. Access is kept during dunning unless `revokePastDue: true`. |
| `subscription.imported` | Subscriptions migrated into Paddle (e.g. from Paddle Classic); reduced like any other update. |

A new subscription belongs to the user whose `paddleCustomerId` matches its Paddle customer, and it
keeps that owner from then on. The plugin doesn't take the owner from `custom_data.userId`, because
anyone can open a checkout with your client token and put another user's id there.

When no user is linked to the customer, the plugin logs an error and stores nothing. Paddle doesn't
resend those events, so if you create subscriptions outside the plugin, set `paddleCustomerId` on the
user through your database first. Your `onEvent` callback still receives every event.

Paddle can deliver these out of order. If `subscription.activated` or `subscription.updated` arrives
before `subscription.created`, that event creates the row and grants access. `onSubscriptionCreated`
still fires when `subscription.created` arrives, and its `subscription` is the newer state already
stored, not the older one in the late event.

Everything else is delivered untouched to your [`onEvent`](#options) callback — the plugin does
nothing with it on its own. Subscribe to these only if you want to handle them yourself:

| Event | Typical use via `onEvent` |
| --- | --- |
| `transaction.completed` | Payment settled — store receipts/invoices, fulfil one-time (non-subscription) purchases. |
| `transaction.paid` | Funds received, ahead of the transaction fully completing. |
| `transaction.payment_failed` | A failed payment attempt — custom dunning notifications, analytics. |
| `customer.updated` | Keep locally cached customer details (email, name) in sync. |
| `adjustment.created` | Refunds and credits — reconcile revenue, or revoke access on a full refund. |

If all you need is subscription state and access control, the `subscription.*` events alone are
sufficient.

## Errors

Every error the plugin returns has a `code`, so you can branch on it rather than on the message.
The plugin's own codes are exported as `PADDLE_ERROR_CODES`:

```ts
import { PADDLE_ERROR_CODES } from "@paddle/better-auth";

if (error.code === PADDLE_ERROR_CODES.ALREADY_SUBSCRIBED) showManageSubscription();
```

| Code | Status | When |
| --- | --- | --- |
| `SUBSCRIPTIONS_NOT_ENABLED` | `400` | `checkout`, `subscription.update` or `subscription.preview` with `subscription.enabled` off. |
| `UNKNOWN_PLAN` | `400` | The `plan` isn't in `subscription.plans`. |
| `EMAIL_VERIFICATION_REQUIRED` | `403` | `checkout` with `requireEmailVerification` on and an unverified email, or linking an existing Paddle customer to an unverified email. See [Paddle customers](#paddle-customers). |
| `CUSTOMER_HELD_BY_ANOTHER_USER` | `403` | The user's email belongs to a Paddle customer linked to another user. |
| `ALREADY_SUBSCRIBED` | `400` | `checkout` for a user who already has a subscription. See [One subscription per user](#one-subscription-per-user). |
| `SUBSCRIPTION_NOT_FOUND` | `404` | The user has no subscription that isn't canceled, or the `subscriptionId` isn't theirs. |
| `MULTIPLE_SUBSCRIPTIONS` | `400` | The user has more than one subscription that isn't canceled, and no `subscriptionId` was passed. |
| `NOTHING_TO_RESTORE` | `400` | `subscription.restore` when Paddle has no cancellation or pause scheduled. |
| `NOT_PAUSED` | `400` | `subscription.resume` when Paddle says the subscription isn't paused. |
| `TRANSACTION_NOT_FOUND` | `404` | `transaction.invoice` for a transaction that doesn't exist or isn't the user's. |
| `INVOICE_NOT_READY` | `400` | `transaction.invoice` before Paddle has issued the invoice. |
| `MISSING_SIGNATURE`, `INVALID_SIGNATURE` | `401` | A webhook request that Paddle didn't sign. |

When Paddle rejects a call, the plugin passes on Paddle's own error code and message, with a status
that says who can fix it:

| Status | When |
| --- | --- |
| `500` | Paddle rejected your API key, or the key lacks a permission: `authentication_missing`, `authentication_malformed`, `invalid_token`, `invalid_access_token`, `invalid_client_token` or `forbidden`. better-auth logs these, so you see them. |
| `429` | Paddle's rate limit (`too_many_requests`). The response has Paddle's `Retry-After` header. |
| `502` | Any other error on Paddle's side. |
| `404` | A code ending in `_not_found`. |
| `422` | Anything else, like a validation error, which the user can act on. |

## Options

| Option | Description |
| --- | --- |
| `paddleClient` | A configured `@paddle/paddle-node-sdk` `Paddle` instance. Required. |
| `webhookSecret` | Secret for the notification destination, used to verify webhook signatures. Required. |
| `checkoutPage` | Your page that renders `<PaddleCheckout />`. Relative paths resolve against the app origin. Required. |
| `checkoutParam` | Query param carrying the transaction id on the checkout page redirect. Default `"txn"`. |
| `createCustomerOnSignUp` | Create a Paddle customer for every new user automatically. Default `true`. |
| `getCustomerCreateParams` | `(data: { user }) => { name?, customData? }` — customize the params sent to `customers.create`. |
| `onCustomerCreate` | `(data: { user, customerId }) => void` — fires once, only when a new Paddle customer is actually created (not when an [existing customer is linked](#linking-an-existing-customer)). |
| `subscription.enabled` | Turn subscription checkout and management on. |
| `subscription.plans` | Array of `{ name, priceId, annualPriceId?, limits? }`, or an async function returning it. Prices must already exist in Paddle. |
| `subscription.prorationBillingMode` | How plan changes are billed: a Paddle proration mode, or `({ subscription, plan, priceId }) => mode` to decide per change. Server-side only. Default `"prorated_immediately"`. |
| `subscription.allowMultipleSubscriptions` | Let `checkout` start a subscription for a user who already has one that isn't canceled. Default `false`: `checkout` returns a `400` with code `ALREADY_SUBSCRIBED`. See [One subscription per user](#one-subscription-per-user). |
| `subscription.requireEmailVerification` | Reject `/paddle/checkout` with 403 for unverified emails. Default `false`. Linking an [existing customer](#linking-an-existing-customer) needs a verified email whatever this is set to. |
| `revokePastDue` | Revoke access when a subscription goes `past_due`. Default `false` (dunning grace period — you keep access while Paddle retries the payment). |
| `onGrantAccess` / `onRevokeAccess` | `(data: { userId, subscription, reason }) => void` — fire on every access-affecting status transition (grant reasons: `active`, `trialing`, `resumed`; revoke reasons: `canceled`, `paused`, `past_due`). |
| `onEvent` | `(event) => void` — catch-all for every verified webhook event, regardless of type. |
| `subscription.onSubscriptionCreated` / `onSubscriptionUpdated` / `onSubscriptionCanceled` | Lifecycle callbacks scoped to the matching webhook event type, called with `{ userId, subscription, event }`. |

## Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `PADDLE_API_KEY` | Server | Authenticates the `@paddle/paddle-node-sdk` client. |
| `PADDLE_WEBHOOK_SECRET` | Server | Verifies incoming webhook signatures (`webhookSecret`). |
| `NEXT_PUBLIC_PADDLE_CLIENT_TOKEN` | Client | Client-side token for `<PaddleCheckout />` (safe to expose). |

Use sandbox credentials with `Environment.sandbox` in development and live credentials with
`Environment.production` in production.
