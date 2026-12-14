import { describe, expect, it } from "vitest";
import {
  CLIENT_TOOL_NAME,
  HomeReplyRequest,
  MAX_REPLY_LENGTH,
  RESIDENT_MEMORY_LIMITS,
  RESIDENT_STORED_TOOLS,
  TurnEventData,
  WAKE_KINDS,
  homeHears,
  recalledCount,
  splitFederatedToolName,
  turnRecallQuery,
} from "../src/index.js";

describe("resident continuity (ADR 0076)", () => {
  it("gives a resident Stored's recall and save, and nothing that deletes", () => {
    expect(Object.values(RESIDENT_STORED_TOOLS)).toEqual(["stored_memory.recall", "stored_memory.save"]);
    for (const name of Object.values(RESIDENT_STORED_TOOLS)) {
      expect(splitFederatedToolName(name)?.appId).toBe("stored");
      // Not a name every model API takes, which is why the host offers its own tools in their place.
      expect(CLIENT_TOOL_NAME.test(name)).toBe(false);
    }
  });

  it("recalls about subjects first, then titles and words, bounded, and not at all about nothing", () => {
    expect(turnRecallQuery([])).toBeNull();
    expect(turnRecallQuery([{ subject: undefined, title: " " }])).toBeNull();
    expect(turnRecallQuery([{ subject: "urn:admetos:operate:task:t1", title: "Acme renewal" }, { subject: "urn:admetos:operate:task:t1", text: "and the\ninvoice" }])).toBe("urn:admetos:operate:task:t1 Acme renewal and the invoice");
    expect(turnRecallQuery([{ text: "x".repeat(5000) }, { title: "y".repeat(5000) }])!.length).toBe(RESIDENT_MEMORY_LIMITS.queryChars);
  });

  it("counts what Stored recalled, and treats anything it cannot read as content", () => {
    expect(recalledCount("[]")).toBe(0);
    expect(recalledCount("No matching memories.")).toBe(0);
    expect(recalledCount(JSON.stringify([{ id: "m1" }, { id: "m2" }]))).toBe(2);
    expect(recalledCount("Acme renews in March")).toBeNull();
    expect(recalledCount('{"id":"m1"}')).toBeNull();
  });

  it("lets a resident hear only who may manage it: its owner, or an org's owners and admins", () => {
    expect(homeHears({ kind: "person", sub: "usr_ada00001" }, "usr_ada00001")).toBe(true);
    expect(homeHears({ kind: "person", sub: "usr_ada00001" }, "usr_bob00001", "owner")).toBe(false);
    expect(homeHears({ kind: "org" }, "usr_bob00001", "admin")).toBe(true);
    expect(homeHears({ kind: "org" }, "usr_bob00001", "owner")).toBe(true);
    expect(homeHears({ kind: "org" }, "usr_bob00001", "member")).toBe(false);
    expect(homeHears({ kind: "org" }, "usr_bob00001", null)).toBe(false);
    expect(homeHears({ kind: "org" }, "usr_bob00001")).toBe(false);
    expect(homeHears({ kind: "org" }, "app:operate", "admin")).toBe(false);
  });

  it("takes a reply for one agent and one person, within Messaging's limit, and a message wake in turn events", () => {
    const ok = { agent: "agt_rabc0000000", name: "Triage", person: "usr_ada00001", text: "Done.", idempotencyKey: "home:eff_0001", untrusted: true };
    expect(HomeReplyRequest.safeParse(ok).success).toBe(true);
    expect(HomeReplyRequest.safeParse({ ...ok, text: "x".repeat(MAX_REPLY_LENGTH + 1) }).success).toBe(false);
    expect(HomeReplyRequest.safeParse({ ...ok, agent: "res_x" }).success).toBe(false);
    expect(HomeReplyRequest.safeParse({ ...ok, person: "someone" }).success).toBe(false);
    // The agent layer always says whether the turn was untrusted.
    const { untrusted: _, ...unsaid } = ok;
    expect(HomeReplyRequest.safeParse(unsaid).success).toBe(false);
    expect(WAKE_KINDS).toContain("message");
    expect(TurnEventData.safeParse({ resident: `res_${"a".repeat(26)}`, turn: `trn_${"b".repeat(26)}`, wake: "message", wakes: 3, outcome: "completed", steps: 1, toolCalls: 1, micros: 0 }).success).toBe(true);
  });
});
