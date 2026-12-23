import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
const source = readFileSync(
  new URL("../src/model.ts", import.meta.url),
  "utf8",
);
const model = await import(
  "data:text/javascript;base64," +
    Buffer.from(
      transformSync(source, { loader: "ts", format: "esm" }).code,
    ).toString("base64")
);
const a = (id, parent) => ({
  id,
  urn: "urn:" + id,
  name: id,
  usage: { day: "2026-12-23", turnsToday: 1, microsToday: 90 },
  budget: { turnsPerDay: 10, microsPerDay: 100 },
  state: "active",
  wakes: parent
    ? [{ kind: "event", subject: "urn:" + parent, type: model.completed }]
    : [],
});
test("Only explicit agent triggers create a chain", () => {
  const x = a("A"),
    y = a("B", "A"),
    z = a("C", "A"),
    w = a("D");
  assert.deepEqual(model.paths([y, z, x, w]), [[x, y], [x, z], [w]]);
  assert.deepEqual(model.paths([y]), [[y]]);
  assert.deepEqual([...model.ancestors(y.id, [x, y])], ["A"]);
  assert.equal(model.triggerName(y.wakes[0], [x, y]), "After A");
});
test("Cycles terminate", () => {
  const l = [a("A", "B"), a("B", "A")];
  assert.deepEqual(model.paths(l), [l]);
});
test("A cap resets on the next UTC day. A paused agent stays paused.", () => {
  const x = a("A");
  x.usage.microsToday = 100;
  assert.equal(model.status(x, "2026-12-23"), "Limit reached");
  assert.equal(model.status(x, "2026-12-24"), "Ready");
  x.state = "paused";
  assert.equal(model.status(x, "2026-12-24"), "Paused");
});
test("Expired decisions are excluded from the queue", () => {
  assert.equal(
    model.reviewable({ group: model.waiting, expires: "2000-01-01" }),
    false,
  );
  assert.equal(model.reviewable({ group: model.waiting }), true);
  assert.equal(model.reviewable({ group: "Decisions" }), false);
});
test("UTC dates, spend, counts, and prior period align", () => {
  const runs = [
    "2026-12-22T23:05:01Z",
    "2026-12-23T00:15:00Z",
    "2026-12-16T01:00:00Z",
  ].map((d) => ({
    turn: { startedAt: Date.parse(d), micros: 123000, toolCalls: 2 },
  }));
  for (const [metric, v] of [
    ["Runs", 1],
    ["Spend", 123000],
    ["Tool calls", 2],
  ]) {
    const rows = model.byDay(runs, "2026-12-23", 7, metric);
    assert.equal(rows[6].count, v);
    assert.equal(rows[6].previous, v);
    assert.equal(rows[5].count, v);
    assert.equal(rows[2].count, 0);
  }
});
test("A trace link requires both identity and an unambiguous execution", () => {
  const agent = { ...a("scout"), agentId: "agt_scout" };
  const check = {
    trace: "trace-1",
    subject: "urn:admetos:govern:agent:agt_scout",
  };
  const run = {
    agent: agent.id,
    turn: { id: "r1", traceId: "trace-1", state: "completed" },
  };
  assert.equal(model.relatedRun(check, [run], [agent]), run);
  assert.equal(
    model.relatedRun({ ...check, trace: "" }, [run], [agent]),
    undefined,
  );
  assert.equal(
    model.relatedRun({ ...check, subject: "urn:other" }, [run], [agent]),
    undefined,
  );
  assert.equal(
    model.relatedRun(
      check,
      [run, { ...run, turn: { ...run.turn, id: "r2" } }],
      [agent],
    ),
    undefined,
  );
  assert.equal(
    model.relatedRun({ ...check, trace: "trace-2" }, [run], [agent]),
    undefined,
  );
});
test("Verification is independent of run completion and open claims", () => {
  assert.equal(
    model.rate({ passed: 0, failed: 0, claims: { open: 3 } }),
    "No checks",
  );
  assert.equal(
    model.rate({ passed: 1, failed: 3, claims: { open: 10 } }),
    "25%",
  );
  assert.equal(model.rate({ passed: 0, failed: 3 }), "0%");
});
test("Latency uses a true median and nearest-rank p95, excluding missing and invalid durations", () => {
  const rows = [200, 100, 800, 900, undefined, -1].map((endedAt) => ({
    turn: { startedAt: 0, endedAt },
  }));
  assert.deepEqual(model.durations(rows), [500, 900]);
  assert.deepEqual(model.durations([]), []);
});
