import type { ApiError } from "@paddle/paddle-node-sdk";
import { APIError } from "better-auth/api";

/**
 * Duck-types the Paddle SDK's ApiError (dist/types/internal/errors/generic.d.ts)
 * rather than using `instanceof`, since the SDK doesn't guarantee identity
 * across module boundaries and tests construct ApiError-shaped mocks.
 */
function isPaddleApiError(error: unknown): error is ApiError {
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { detail?: unknown }).detail === "string"
  );
}

/**
 * Wraps a Paddle SDK mutation call so its ApiError is translated into a
 * structured better-auth APIError (proper 4xx + safe message) instead of an
 * unhandled rejection that better-auth turns into a bodyless 500. Only the
 * error `code` and `detail` fields are surfaced — never SDK/internal
 * details or secrets. Non-ApiError failures (network, auth, rate limit,
 * etc.) are rethrown untouched.
 */
export async function withPaddleErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toApiError(error);
  }
}

/** The error `withPaddleErrors` throws, for a caller that has to inspect the original error first. */
export function toApiError(error: unknown): unknown {
  if (!isPaddleApiError(error)) return error;
  // Paddle names a missing entity's error `*_not_found`. Anything else, like a validation error or
  // a change the subscription's state doesn't allow, is one the caller can act on.
  const status = error.code.endsWith("_not_found") ? "NOT_FOUND" : "UNPROCESSABLE_ENTITY";
  return new APIError(status, { message: error.detail, code: error.code });
}
