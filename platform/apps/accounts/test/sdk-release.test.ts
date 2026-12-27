import { describe, expect, it } from "vitest";
import { pendingToolChanges, type ToolPolicyDeclaration as Policy } from "@admetos/contracts";
import control from "../../../docs/sdk/v1/evidence/registration-control.json";
import { D1_QUERY_LIMIT, queryMeter, withQueryMeter } from "../src/queries.js";
import { manifest, operatorBrowser, registerThroughPage, setup, type Env } from "./helpers.js";

const previous: Policy[] = [{ name: "get", effect: "read" }, { name: "save", effect: "write" }];
const current: Policy[] = [{ name: "get", effect: "read" }, { name: "save", effect: "destructive" }, { name: "share", effect: "write" }];
const pins = [null, previous, current, [current[0]!], [current[0]!, current[1]!], [{ name: "removed", effect: "read" } as Policy]];
const product = (tools: Policy[]) => ({
  ...manifest({ id: "notebook" }) as object,
  mcp: { url: "https://notebook.example.com/mcp", tools },
});

function install(env: Env, size: number, diverse: boolean) {
  const add = env.sqlite.prepare(`insert into organization (id, name, slug, createdAt) values (?, 'Example', ?, 1)`);
  const grant = env.sqlite.prepare(`insert into "appInstallation"
    (id, organizationId, appId, scopes, status, installedBy, createdAt, updatedAt, tools)
    values (?, ?, ?, '[]', ?, 'owner', 1, 1, ?)`);
  const expected = new Map<string, { id: string; pending: number }>();
  const equal = new Map<string | null, number>();
  env.sqlite.transaction(() => {
    for (let i = 0; i <= size; ++i) {
      const pos = String(i).padStart(5, "0"), org = "org_" + pos, id = "ins_" + pos;
      const tools = diverse ? [...(pins[i % pins.length] ?? []), { name: "old" + pos, effect: "read" as const }] : pins[i % pins.length]!;
      const raw = tools === null ? null : JSON.stringify(tools);
      add.run(org, "workspace-" + pos);
      grant.run(id, org, "notebook", i === size ? "removed" : "active", raw);
      if (i === size) continue;
      if (!equal.has(raw)) equal.set(raw, pendingToolChanges(tools ?? [], current).length);
      expected.set(org, { id, pending: equal.get(raw)! });
    }
    grant.run("ins_other", "org_00000", "other", "active", null);
  })();
  return { expected, policies: equal.size };
}

async function trial(size: number, diverse = false) {
  const env = await setup();
  const browser = await operatorBrowser(env);
  await registerThroughPage(env, product(previous), { browser });
  const { expected, policies } = install(env, size, diverse);
  const bytes = () => env.sqlite.prepare(`select id, tools, status from "appInstallation" order by id`).all();
  const before = bytes();
  const change = () => withQueryMeter(async () => {
    await registerThroughPage(env, product(current), { browser });
    return queryMeter()!.used();
  }, { limit: D1_QUERY_LIMIT });
  const statements = await change();
  const notices = () => env.sqlite.prepare(`select organizationId, target, actorType, detail from "auditLog"
    where action = 'installation.tools_changed' order by seq`).all() as
    { organizationId: string; target: string; actorType: string; detail: string }[];
  const actual = notices(), seen = new Set<string>();
  let duplicate = 0, extra = 0, wrong = 0;
  for (const row of actual) {
    const match = expected.get(row.organizationId);
    if (!match) { extra++; continue; }
    if (seen.has(row.organizationId)) duplicate++;
    seen.add(row.organizationId);
    const detail = JSON.parse(row.detail);
    if (row.actorType !== "operator" || row.target !== "notebook" || detail.installationId !== match.id ||
        detail.pending !== match.pending || detail.added !== "share" || detail.tightened !== "save" ||
        detail.loosened || detail.removed) wrong++;
  }
  const unchanged = await change();
  expect(notices()).toEqual(actual);
  expect(bytes()).toEqual(before);
  env.sqlite.close();
  return { size, policies, statements, unchanged, notices: actual.length, missing: size - seen.size, duplicate, extra, wrong };
}

describe("audit of one product release across workspaces (ADR 0026)", () => {
  it("measures the existing adapter and the complete operator path", async () => {
    const rows = [];
    for (const size of [1, 63, 64, 65, 99, 100, 101, 256, 4096]) rows.push(await trial(size));
    rows.push(await trial(256, true));
    expect(rows).toEqual(control.observations);
    expect(rows.every((r) => !r.wrong && !r.duplicate && !r.extra)).toBe(true);
  }, 90_000);
});
