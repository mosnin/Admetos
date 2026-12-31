import { readBodyJson } from "@admetos/sdk/body";
import type { DriveErrorCode, DriveResult } from "@admetos/contracts";

/** Shared wire format only. Keep authorization and member identity outside
 * these helpers so link responses can reuse them without session data. */
export type Input = Record<string, unknown>;

/** Decode each component once. An invalid escape must not become an
 * exception response or silently shorten a path to a different route. */
export function segments(path: string): string[] | null {
  try {
    return path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
}

const ID = /^(fil|fld|ver|shr)_[A-Za-z0-9]{16,40}$/;

export const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

/** Drive's refusal codes as the app's closed set (src/client/http.ts reads the status). Drive's message never leaves. */
const STATUS = {
  not_found: [404, "not_found"],
  blocked: [404, "not_found"],
  inspection_held: [503, "inspection_held"],
  invalid: [400, "invalid"],
  forbidden: [403, "forbidden"],
  quota_exceeded: [413, "full"],
  too_large: [413, "too_large"],
  payment_required: [402, "unpaid"],
  conflict: [409, "conflict"],
  preserved: [423, "preserved"],
  upload_closed: [409, "conflict"],
  idempotency_conflict: [409, "conflict"],
  rate_limited: [429, "unavailable"],
  unavailable: [503, "unavailable"],
  copy_widens: [403, "forbidden"],
  link_exhausted: [409, "conflict"],
} as const satisfies Record<DriveErrorCode, readonly [number, string]>;

// A newer Worker can return an unknown code. Do not echo the code or
// accidentally resolve a property inherited from Object.prototype.
export function refusal(code: string) {
  return Object.hasOwn(STATUS, code) ? STATUS[code as DriveErrorCode] : STATUS.unavailable;
}

export function answer<T>(r: DriveResult<T>, ok: (v: T) => unknown): Response {
  if (r.ok) return json(ok(r.value));
  const [status, error] = refusal(r.code);
  return json({ error }, status);
}

export const idOk = (id: string | undefined, prefix?: string): id is string => !!id && ID.test(id) && (!prefix || id.startsWith(prefix));
export const str = (v: unknown, max = 255) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

export function badBody(error: "invalid" | "too_large") {
  return json({ error }, error === "too_large" ? 413 : 400);
}

export async function body(req: Request): Promise<Record<string, unknown> | Response> {
  const result = await readBodyJson(req, 16_000);
  if (!result.ok) return badBody(result.error);
  const v = result.value;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : badBody("invalid");
}
