import { expect, it } from "vitest";
import { Browser, cheapPasswordHasher, org, person, setup } from "./helpers.js";
import { readPoggleMeters, type PoggleMeterSource } from "../src/poggle-health.js";

function report(org: string, minutes = 60, at = Date.now(), state = "matched") {
  const end = Math.floor(at / 60000) * 60000;
  const empty = state === "empty";
  const matched = empty ? 0 : state === "matched" ? 12 : 11;
  const result = {
    schema: "poggle.workspace-meters/1",
    org,
    minutes,
    at,
    end,
    matched,
    status: state,
    discrepancies: state === "review" ? 1 : 0,
    outstanding: state === "waiting" ? 1 : 0,
    unobserved: empty ? minutes : minutes - 12,
    p95DelayMs: empty ? null : 1087,
  };
  return {
    ...result,
    ...(state === "matched"
      ? {
          values: {
            calls: 2400,
            errors: 3,
            denied: 4,
            conflicts: 1,
            replays: 8,
            p95UpperMs: 250,
            traffic: { browser: 190, agent: 1050, mcp: 1040, product: 100, system: 20 },
            signals: {
              planned: 118,
              claims: 95,
              expired: 1,
              blocks: 3,
              submissions: 92,
              autoAccepted: 55,
              reviewAccepted: 28,
              reviewEntries: 33,
              returned: 1,
              invalidated: 2,
              passed: 90,
              failed: 1,
              held: 1,
              matched: 31,
              mismatch: 1,
              incidentsOpened: 3,
              incidentsAcknowledged: 2,
              incidentsResolved: 1,
              incidentsRecovered: 1,
              incidentsStopped: 0,
              effectsVerified: 19,
              effectsRefuted: 1,
              effectsUnknown: 0,
              toolUnknown: 1,
              rolloutHalted: 0,
              deliveryHolds: 0,
              tokens: 300000,
              cents: 1250,
              missingUsage: 1,
              readerUnknown: 0,
              readerMicros: 1800,
            },
          },
        }
      : {}),
  };
}

it("keeps the product page inexpensive and restricts the selected workspace's health report to managers", async () => {
  const requests: unknown[] = [];
  let state = "matched";
  const a = await setup({
    passwordHasher: cheapPasswordHasher,
    poggleMeters: {
      async overview(viewer, workspace, minutes) {
        requests.push([viewer, workspace, minutes]);
        return report(workspace, minutes, Date.now(), state);
      },
    },
  });
  const team = await org(a, "poggletest");
  const outside = await person(a, "external@other-org.example");
  const home = "/dashboard/products/poggle?org=" + team.slug;
  const path = home + "&view=health&minutes=360";
  expect((await new Browser(a).fetch(path)).status).toBe(303);
  expect((await outside.browser.fetch(path)).status).toBe(403);
  expect((await team.member.browser.fetch(path)).status).toBe(403);
  expect(await (await team.member.browser.fetch(home)).text()).not.toContain("Poggle health");
  const index = await (await team.owner.browser.fetch(home)).text();
  expect(index).toContain("Poggle health");
  expect(index).toContain("Open Poggle workspace");
  expect(requests).toHaveLength(0);
  const response = await team.owner.browser.fetch(path);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("content-security-policy")).toContain("script-src 'none'");
  expect(requests).toEqual([[team.owner.id, team.id, 360]]);
  const body = await response.text();
  expect(body).toContain('name="view" value="health"');
  expect(body).toContain('name="minutes" value="360"');
  for (const value of [
    "2,400",
    "$12.50",
    "300,000",
    "83",
    "1 report missing usage",
    "12 matched",
    "%2Fapp%2Fmonitor%3Fminutes%3D360",
    "View incidents",
  ])
    expect(body).toContain(value);
  for (const excluded of [team.owner.id, team.owner.email, team.member.email, "payload", "receiptList", "lastDigest"])
    expect(body).not.toContain(excluded);
  for (state of ["review", "waiting", "empty"]) {
    const html = await (await team.owner.browser.fetch(path)).text();
    for (const value of ["2,400", "$12.50", "300,000", "Checks passed"]) expect(html).not.toContain(value);
    expect(html).toContain(state === "empty" ? "Neither service" : "Totals are withheld");
  }
  await team.owner.browser.fetch(home + "&view=health&minutes=1e3");
  expect(requests.at(-1)).toEqual([team.owner.id, team.id, 60]);
});
it("shows no totals if the service is unavailable, the report is incomplete or its scope changes", async () => {
  const env = await setup({ passwordHasher: cheapPasswordHasher });
  const team = await org(env, "pogglenoservice");
  const res = await team.owner.browser.fetch("/dashboard/products/poggle?org=pogglenoservice&view=health");
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("could not confirm");
  const now = Date.now();
  const correct = report(team.id, 60, now);
  const read = (overview: PoggleMeterSource["overview"]) =>
    readPoggleMeters({ overview }, team.owner.id, team.id, 60, () => now);
  const value = correct.values!;
  expect(await read(async () => correct)).toMatchObject({ values: { calls: 2400 } });
  for (const change of [
    { at: now - 120000 },
    { end: correct.end - 180000 },
    { end: now + 60000 },
    { minutes: 360 },
    { org: "another" },
    { status: "review" },
    { matched: 9 },
    { unobserved: -1 },
    { outstanding: 1 },
    { unexpected: "Private information" },
    { values: undefined },
    { values: { ...value, calls: 12 } },
    { values: { ...value, signals: {} } },
    { values: { ...value, p95UpperMs: 120 } },
    { values: { ...value, traffic: { ...value.traffic, agent: 1 } } },
    { values: { ...value, errors: 100000 } },
    { values: { ...value, signals: { ...value.signals, task_id: "unwanted" } } },
  ])
    expect(await read(async () => ({ ...correct, ...change }))).toBeUndefined();
  expect(
    await read(async () => {
      throw Error("private failure");
    }),
  ).toBeUndefined();
});
