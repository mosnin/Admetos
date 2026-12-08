import { describe, expect, it } from "vitest";
import {
  BUDGET_CEILINGS,
  DEFAULT_BUDGET,
  EVENT_TYPE_PATTERN,
  ModelRoute,
  RESIDENT_EVENT_TYPES,
  RESIDENT_STATES,
  RESIDENT_TRANSITIONS,
  ResidentSpec,
  SPECIALIST_KEY_PATTERN,
  budgetProblems,
  effectKey,
  nextState,
  residentGovernKey,
  residentUrn,
  ObjectUrn,
  transitionNeedsPerson,
} from "../src/index.js";

const ID = "res_0123456789abcdefghijklmnop";
const spec = { name: "Inbox triage", instructions: "Sort new tasks.", owner: { kind: "person", sub: "usr_ada00001" }, model: { via: "admetos", model: "anthropic/claude-sonnet" }, wakes: [] };

describe("residents (ADR 0054)", () => {
  it("names a resident as an agents record and provisions it within the specialist key pattern", () => {
    expect(ObjectUrn.safeParse(residentUrn(ID)).success).toBe(true);
    expect(SPECIALIST_KEY_PATTERN.test(residentGovernKey(ID))).toBe(true);
    for (const t of Object.values(RESIDENT_EVENT_TYPES)) expect(EVENT_TYPE_PATTERN.test(t)).toBe(true);
  });

  it("never takes a key, only a named credential, and only with byok", () => {
    expect(ModelRoute.safeParse({ via: "byok", model: "openai/gpt-x", credential: "conn_openai" }).success).toBe(true);
    expect(ModelRoute.safeParse({ via: "byok", model: "openai/gpt-x" }).success).toBe(false);
    expect(ModelRoute.safeParse({ via: "admetos", model: "openai/gpt-x", credential: "conn_openai" }).success).toBe(false);
    expect(ModelRoute.safeParse({ via: "byok", model: "openai/gpt-x", credential: "sk-proj-abc/def" }).success).toBe(false);
    expect(ModelRoute.safeParse({ via: "byok", model: "openai/gpt-x", credential: "conn", apiKey: "sk-x" }).success).toBe(false);
  });

  it("defaults to propose and the default budget, which is within the ceilings", () => {
    const s = ResidentSpec.parse(spec);
    expect(s.autonomy).toBe("propose");
    expect(s.budget).toEqual(DEFAULT_BUDGET);
    expect(budgetProblems(DEFAULT_BUDGET)).toEqual([]);
    expect(budgetProblems({ ...DEFAULT_BUDGET, turnsPerDay: BUDGET_CEILINGS.turnsPerDay + 1 })).toEqual([`turnsPerDay over ${BUDGET_CEILINGS.turnsPerDay}`]);
  });

  it("closes the wake grammar", () => {
    expect(ResidentSpec.safeParse({ ...spec, wakes: [{ kind: "webhook", url: "https://x" }] }).success).toBe(false);
    expect(ResidentSpec.safeParse({ ...spec, wakes: [{ kind: "event", type: "com.admetos.operate.task.*" }, { kind: "schedule", cron: "0 9 * * 1-5" }, { kind: "mention" }] }).success).toBe(true);
  });

  it("moves only along the lifecycle, and only a person starts an agent", () => {
    const table: Record<string, Record<string, string | null>> = {};
    for (const s of RESIDENT_STATES) {
      table[s] = {};
      for (const t of RESIDENT_TRANSITIONS) table[s]![t] = nextState(s, t);
    }
    expect(table).toEqual({
      draft: { activate: "active", pause: null, resume: null, stop: "stopped" },
      active: { activate: null, pause: "paused", resume: null, stop: "stopped" },
      paused: { activate: null, pause: null, resume: "active", stop: "stopped" },
      stopped: { activate: null, pause: null, resume: null, stop: null },
    });
    expect(RESIDENT_TRANSITIONS.filter(transitionNeedsPerson)).toEqual(["activate", "resume"]);
  });

  it("derives the same effect key for the same step, and a different one for another", async () => {
    expect(await effectKey(ID, "trn_1", 0)).toBe(await effectKey(ID, "trn_1", 0));
    expect(await effectKey(ID, "trn_1", 0)).not.toBe(await effectKey(ID, "trn_1", 1));
  });
});
