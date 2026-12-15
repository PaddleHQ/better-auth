import type { User } from "better-auth";
import { APIError } from "better-auth/api";
import type { DBAdapter } from "better-auth/types";
import { PADDLE_ERROR_CODES } from "./error-codes";
import { toApiError, withPaddleErrors } from "./paddle-error";
import type { PaddleOptions } from "./types";

export async function getOrCreatePaddleCustomer(args: {
  options: PaddleOptions;
  adapter: DBAdapter;
  user: User & { paddleCustomerId?: string | null };
}): Promise<string> {
  const { options, adapter, user } = args;
  if (user.paddleCustomerId) return user.paddleCustomerId;

  const paddle = options.paddleClient;
  const extra = (await options.getCustomerCreateParams?.({ user })) ?? {};
  let customerId: string;
  let created = false;

  try {
    const customer = await paddle.customers.create({
      email: user.email,
      name: extra.name ?? user.name ?? undefined,
      customData: { ...extra.customData, userId: user.id },
    });
    customerId = customer.id;
    created = true;
  } catch (error) {
    // Paddle customer emails are unique — on a genuine duplicate-email conflict,
    // link the existing customer instead of masking unrelated errors (network,
    // rate limit, auth, etc.) behind a fallback lookup.
    if (!isCustomerConflict(error)) throw toApiError(error);
    const existing = await withPaddleErrors(() => findCustomerByEmail(paddle, user.email));
    if (!existing) throw toApiError(error);
    await assertCanLink({ adapter, user, existing });
    customerId = existing.id;
  }

  await adapter.update({
    model: "user",
    where: [{ field: "id", value: user.id }],
    update: { paddleCustomerId: customerId },
  });
  if (created) await options.onCustomerCreate?.({ user, customerId });
  return customerId;
}

/** A stale address misdirects Paddle's emails and blocks whoever signs up with it next. */
export async function syncCustomerEmail(args: {
  options: PaddleOptions;
  user: User & { paddleCustomerId?: string | null };
}): Promise<void> {
  const { options, user } = args;
  if (!user.paddleCustomerId) return;
  const paddle = options.paddleClient;
  const customer = await paddle.customers.get(user.paddleCustomerId);
  if (customer.email === user.email) return;
  await paddle.customers.update(user.paddleCustomerId, { email: user.email });
}

/**
 * Detects Paddle's duplicate-customer-email conflict so we only fall back to
 * an email lookup for that specific case, not for arbitrary create failures.
 *
 * @paddle/paddle-node-sdk exposes errors via its
 * `ApiError` class (dist/types/internal/errors/generic.d.ts), which carries
 * `code`, `type`, and `detail` string fields sourced from the API's
 * `ErrorDetail` response shape (dist/types/internal/types/response.d.ts) —
 * there is no HTTP status code surfaced on the error itself. Paddle's
 * duplicate-email error reports `code: "customer_already_exists"`. We also
 * accept an explicit `status`/`statusCode` of 409 in case a different
 * transport surfaces it that way, without assuming the SDK provides one.
 */
function isCustomerConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, status, statusCode } = error as {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
  };
  if (code === "customer_already_exists") return true;
  return status === 409 || statusCode === 409;
}

interface ExistingCustomer {
  id: string;
  customData?: Record<string, unknown> | null;
}

/**
 * Linking hands over the customer's portal, invoices and saved payment methods, and a matching
 * email alone doesn't prove the user owns them: sign-up doesn't verify it and emails get reused.
 */
async function assertCanLink(args: {
  adapter: DBAdapter;
  user: User;
  existing: ExistingCustomer;
}): Promise<void> {
  const { adapter, user, existing } = args;
  const holder = await adapter.findOne<{ id: string }>({
    model: "user",
    where: [{ field: "paddleCustomerId", value: existing.id }],
  });
  if (holder) {
    if (holder.id === user.id) return;
    throw new APIError("FORBIDDEN", {
      message: "This email belongs to another account's billing customer",
      code: PADDLE_ERROR_CODES.CUSTOMER_HELD_BY_ANOTHER_USER,
    });
  }
  // Created for this user by an earlier call whose id never reached the user record.
  if (existing.customData?.userId === user.id) return;
  if (!user.emailVerified) {
    throw new APIError("FORBIDDEN", {
      message: "Email verification required",
      code: PADDLE_ERROR_CODES.EMAIL_VERIFICATION_REQUIRED,
    });
  }
}

async function findCustomerByEmail(
  paddle: PaddleOptions["paddleClient"],
  email: string,
): Promise<ExistingCustomer | null> {
  for await (const customer of paddle.customers.list({ email: [email] }) as AsyncIterable<ExistingCustomer>) {
    return customer;
  }
  return null;
}
