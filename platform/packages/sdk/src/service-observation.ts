/** The fixed vocabulary of one local MCP boundary. Never supply a request identifier. */
export type ServiceRole = "app" | "ingress" | "owner";
export type ServiceOutcome = "ok" | "invalid" | "denied" | "refused" | "busy" | "upstream" | "error" | "deadline" | "cancelled";
export type ServiceActor = "unknown" | "person" | "agent";
export type ServiceOperation = "unknown" | "control" | "read" | "change";

/** One response may precede the release of the underlying admission reservation. */
export type ServiceMetric = { readonly role: ServiceRole } & (
  | { readonly phase: "request" | "reserve" }
  | { readonly phase: "release"; readonly durationMs: number; readonly afterResponse: boolean }
  | { readonly phase: "response"; readonly durationMs: number; readonly reserved: boolean;
      readonly actor: ServiceActor; readonly operation: ServiceOperation; readonly outcome: ServiceOutcome }
);

type Observer = (metric: ServiceMetric) => void;
const now = () => typeof performance === "undefined" ? Date.now() : performance.now();
const elapsed = (start: number) => Math.max(0, now() - start);

/** No access to the body, claims, paths or handler values. Observers must return promptly. */
export function serviceObservation(role: ServiceRole, observer: Observer) {
  const start = now();
  let reservedAt: number | undefined;
  let responded = false;
  function emit(metric: ServiceMetric) {
    try {
      const result = observer(Object.freeze(metric));
      if (result !== undefined) void Promise.resolve(result).catch(() => {});
    } catch { /* Never change the response or the disposition of a slot. */ }
  }
  emit({ role, phase: "request" });
  const record = {
    actor: "unknown" as ServiceActor,
    operation: "unknown" as ServiceOperation,
    result: "invalid" as "ok" | "invalid" | "refused",
    reserve() {
      reservedAt = now();
      emit({ role, phase: "reserve" });
    },
    release() {
      if (reservedAt === undefined) return;
      const durationMs = elapsed(reservedAt);
      reservedAt = undefined;
      emit({ role, phase: "release", durationMs, afterResponse: responded });
    },
    respond(status: number, stopped?: "deadline" | "cancelled") {
      responded = true;
      // A forwarded 504 is a failure at a different boundary from our own deadline.
      const outcome: ServiceOutcome = stopped ?? (status === 429 ? "busy"
        : status === 401 || status === 403 ? "denied"
        : status === 502 || status === 504 ? "upstream"
        : status >= 500 ? "error" : status >= 400 ? "invalid"
        : status === 202 ? "ok" : record.result);
      emit({ role, phase: "response", outcome, durationMs: elapsed(start),
        reserved: reservedAt !== undefined, actor: record.actor, operation: record.operation });
    },
  };
  return record;
}

export type ServiceObservation = ReturnType<typeof serviceObservation>;
