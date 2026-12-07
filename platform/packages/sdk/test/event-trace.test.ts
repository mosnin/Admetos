import { describe, expect, it } from "vitest";
import { createEvent } from "../src/events.js";
import { objectEvent } from "../src/objects.js";
import { formatTraceparent, inTrace, runWithTrace, startTrace } from "../src/trace.js";

const CALLER = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const EXPLICIT = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
const base = { source: "adm://operate", type: "com.admetos.operate.task.created", orgid: "org_acme", actortype: "system" as const, actorid: "operate" };
const object = () =>
  objectEvent({ app: "operate", kind: "task", id: "t_7", verb: "created", orgid: "org_acme", actor: { type: "system", id: "operate" }, object: { is: "work", title: "Ship it", state: "open" } });

describe("events carry the current trace", () => {
  it("sets traceparent to the current span inside a trace, the same value every time", () => {
    const trace = startTrace(CALLER);
    runWithTrace("operate", trace, () => {
      const a = createEvent(base);
      const b = createEvent(base);
      expect(a.traceparent).toBe(formatTraceparent(trace));
      expect(b.traceparent).toBe(a.traceparent);
      expect(object().traceparent).toBe(formatTraceparent(trace));
    });
    inTrace("operate", () => {
      expect(createEvent(base).traceparent).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
    }, CALLER);
  });

  it("leaves traceparent unset outside a trace", () => {
    expect(createEvent(base).traceparent).toBeUndefined();
    expect("traceparent" in createEvent(base)).toBe(false);
    expect(object().traceparent).toBeUndefined();
  });

  it("keeps an explicit traceparent over the current trace", () => {
    inTrace("operate", () => {
      expect(createEvent({ ...base, traceparent: EXPLICIT }).traceparent).toBe(EXPLICIT);
      expect(
        objectEvent({ app: "operate", kind: "task", id: "t_7", verb: "created", orgid: "org_acme", actor: { type: "system", id: "operate" }, traceparent: EXPLICIT }).traceparent,
      ).toBe(EXPLICIT);
    }, CALLER);
    expect(createEvent({ ...base, traceparent: EXPLICIT }).traceparent).toBe(EXPLICIT);
  });
});
