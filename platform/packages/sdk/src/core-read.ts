import type { ToolOutcome } from "./gateway.js";
import { AdmetosError, httpCode } from "./transport.js";

/** A gateway core read has no approval, completion or automatic recovery path. */
export function failedCoreRead(result: Exclude<ToolOutcome, { kind: "result" }>): never {
  switch (result.kind) {
    case "refused": {
      const status = result.code >= 400 && result.code <= 599 ? result.code : undefined;
      throw new AdmetosError(status ? httpCode(status) : "forbidden", true, status, result.retryAfterMs, result.traceId);
    }
    case "indeterminate":
      throw new AdmetosError(result.reason === "gateway" ? "unavailable" : result.reason, true, undefined, undefined, result.traceId);
    case "tool_error":
      // Hidden, absent and temporarily unavailable can be indistinguishable. Never parse refusal text.
      throw new AdmetosError("unavailable", true);
    default:
      throw new AdmetosError("invalid_response", true);
  }
}
