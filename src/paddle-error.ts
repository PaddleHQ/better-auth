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

// Paddle's codes for an API key that is missing, wrong or lacks a permission: https://developer.paddle.com/errors/overview
const API_KEY_ERRORS = new Set([
  "authentication_missing",
  "authentication_malformed",
  "invalid_token",
  "invalid_access_token",
  "invalid_client_token",
  "forbidden",
]);

/**
 * Wraps a Paddle SDK call so a Paddle ApiError becomes a better-auth APIError
 * with Paddle's `code` and `detail` and a status that says who can fix it,
 * instead of an unhandled rejection that better-auth turns into a bodyless 500.
 * Anything else, such as a network failure, is rethrown untouched.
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
  const body = { message: error.detail, code: error.code };
  // Paddle types a rate limit as `api_error`, so it has to be checked before that rule:
  // https://developer.paddle.com/errors/shared/too_many_requests
  if (error.code === "too_many_requests") {
    const headers: Record<string, string> = error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {};
    return new APIError("TOO_MANY_REQUESTS", body, headers);
  }
  // The app's configuration is wrong, not the request. better-auth logs a 500, so the app owner sees it.
  if (API_KEY_ERRORS.has(error.code)) return new APIError("INTERNAL_SERVER_ERROR", body);
  if (error.type === "api_error") return new APIError("BAD_GATEWAY", body);
  // Anything else, like a validation error or a change the subscription's state doesn't allow, is
  // one the caller can act on.
  return new APIError(error.code.endsWith("_not_found") ? "NOT_FOUND" : "UNPROCESSABLE_ENTITY", body);
}
