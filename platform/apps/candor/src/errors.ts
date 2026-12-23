/**
 * Candor's closed set of error codes (specs/candor.md, "Errors"). Every
 * refusal is `{error, message}` with one of these codes and its status; a
 * route never answers a code that is not listed here.
 */
export const ERROR_STATUS = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  person_required: 403,
  drafting_disabled: 403,
  /** Billing refused a charge: answered with billing's own status (402 or 403) and body, unchanged (specs/candor.md "Money"). */
  billing_refused: 402,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  review_incomplete: 409,
  file_not_ready: 409,
  precondition_failed: 412,
  uncited: 422,
  rate_limited: 429,
  candor_unavailable: 500,
  drive_unavailable: 503,
  billing_unavailable: 503,
  service_unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

/** Portal codes (M4): the same shape, worded so they never say whether an address is known. */
export const PORTAL_ERROR_STATUS = {
  code_expired: 400,
  wrong_code: 400,
  too_many_attempts: 429,
  nda_required: 403,
  awaiting_approval: 202,
  access_ended: 403,
} as const;

export type PortalErrorCode = keyof typeof PORTAL_ERROR_STATUS;

/**
 * What a service operation returns: a value, or one closed error. `billing` is
 * set only with `billing_refused`: billing's status and body, which the route
 * answers unchanged so the x402 challenge reaches the caller.
 */
export type Outcome<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string; billing?: { status: 402 | 403; body: unknown } };

export const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
export const fail = (code: ErrorCode, message: string): Outcome<never> => ({ ok: false, code, message });
export const billingRefused = (status: 402 | 403, body: unknown): Outcome<never> => ({ ok: false, code: "billing_refused", message: "the workspace's wallet refused the charge", billing: { status, body } });
