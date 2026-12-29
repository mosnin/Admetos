import { expect, it } from "vitest";
import {
  ACCEPT_CREDENTIAL_META, MCP_READ_CHECK_LIMIT, McpChangeCheck, McpPreparedReads, UNTRUSTED_OUTPUT_META,
  catalogTool, mcpDigest, providerToolSlug,
} from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { POLICY_DENIED } from "@admetos/mcp/src/gateway.js";
import inventory from "../../integrations/mcp/inventory.json";
import { world, AGENT, type InvocationFixture, type Json } from "./mcp-products-world.js";
import { listingFixtures } from "./mcp-fixtures.js";
import { invocationData, type ProbeRole } from "./mcp-invocation-inputs.js";

type World = Awaited<ReturnType<typeof world>>;
type Tool = (typeof inventory.tools)[number];
const roles = ["member", "admin", "owner", "agent"] as const;
const metadata = () => listingFixtures().then(fixtures => {
  const entries = new Map<string, { required: string[]; key: boolean }>();
  for (const [app, [, all]] of fixtures) {
    const tools = Array.isArray(all) ? all : record(all) ? all.tools : undefined;
    if (!Array.isArray(tools)) throw Error("Missing product metadata for " + app);
    for (const { name, inputSchema: input } of tools) {
      const id = app + "_" + name;
      if (entries.has(id)) throw Error("Duplicate operation");
      entries.set(id, { required: input.required ?? [], key: Object.hasOwn(input.properties ?? {}, "idempotencyKey") });
    }
  }
  expect([...entries.keys()].sort()).toEqual(inventory.tools.map(t => t.name).sort());
  return entries;
});

async function identity(w: World, role: ProbeRole) {
  if (role === "agent") return { subject: AGENT.id, token: w.agent };
  const actor = role === "admin" ? w.admin! : w.acme[role];
  // Grant the same scopes to all three people. A missing scope must never
  // accidentally explain a role denial.
  const form = new URLSearchParams({ name: "Local exercise", org: "acme", days: "1", selection: "inherit" });
  for (const scope of new Set(inventory.tools.filter(t => t.audiences.includes("owner")).flatMap(t => t.scopes))) {
    form.append("scope", scope);
  }
  const issued = await actor.browser.fetch("/mcp-keys", {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: form.toString(),
  });
  const token = /value="(amk_[A-Za-z0-9]+)"/.exec(await issued.text())?.[1];
  if (!token) throw Error("Missing local key for " + role);
  return { subject: actor.id, token };
}

async function conditions(w: World, token: string, role: ProbeRole) {
  const guards = new Map<string, string>();
  const reads = inventory.tools.filter(t => t.effect === "read");
  const width = MCP_READ_CHECK_LIMIT;
  for (let i = 0; i < reads.length; i += width) {
    const group = reads.slice(i, i + width);
    const check = await w.rpc(token, "tools/call", {
      name: "admetos_search", arguments: { reads: group.map(t => t.name), includeReadGuards: true },
    });
    const verified = McpPreparedReads.parse(check.structuredContent);
    expect(verified.reads.map(r => r.name)).toEqual(group.map(t => t.name));
    for (const [index, row] of verified.reads.entries()) {
      const tool = group[index]!;
      expect(row.state, row.name).toBe(tool.audiences.includes(role) ? "listed" : "unavailable");
      if (row.state === "listed") {
        expect(row.details.requiredScopes).toEqual(tool.scopes);
        guards.set(row.name, row.ifReadMatches);
      }
    }
  }
  expect(new Set(guards.values()).size).toBe(guards.size);
  expect(w.policy.requests).toHaveLength(0);
  expect(w.seen.every(x => x.method === "tools/list")).toBe(true);
  return guards;
}

function checkResult(row: Tool, body: Json, args: Json, role: ProbeRole) {
  const label = role + "/" + row.name;
  if (row.id === "connections") {
    expect(body, label).toHaveProperty("receipt");
    expect(body, label).toHaveProperty("data");
    return;
  }
  switch (row.name) {
    case "billing_org_budgets": expect(body).toHaveProperty("budgets"); break;
    case "billing_wallet_summary": expect(body).toHaveProperty("availableMicros"); break;
    case "candor_access_requests_list": expect(body).toHaveProperty("requests"); break;
    case "candor_answers_search": expect(body).toHaveProperty("answers"); break;
    case "candor_disclosure_log_verify": expect(body.ok).toBe(true); break;
    case "candor_disclosures_list": expect(body).toHaveProperty("disclosures"); break;
    case "candor_evidence_get": expect(body.urn).toBe(args.evidence); break;
    case "candor_evidence_list": expect(body.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Example" })])); break;
    case "candor_review_get": expect(body.review).toMatchObject({ urn: args.review }); break;
    case "candor_review_list": expect(body.reviews).toHaveLength(1); break;
    case "cards_get_payment":
      expect(body.paymentId).toBe(args.paymentId);
      expect(body).not.toHaveProperty("checkoutToken");
      expect(body).not.toHaveProperty("checkoutUrl");
      break;
    case "cards_list_cards": expect(body).toHaveProperty(role === "agent" ? "grants" : "cards"); break;
    case "collab_list_comments": expect(body).toMatchObject({ room: args.room, thread: args.thread, comments: [{ text: "Example" }] }); break;
    case "collab_list_threads": expect(body.threads).toHaveLength(1); break;
    case "collab_recent_notifications": expect(body).toHaveProperty("notifications"); break;
    case "drive_get_bulk_plan": expect(body.plan).toBe(args.plan); break;
    case "drive_get_file": expect(body.urn).toBe(args.file); break;
    case "drive_list_activity": expect(body).toHaveProperty("items"); break;
    case "drive_list_files": case "drive_search_files": expect(body.files).toHaveLength(1); break;
    case "drive_read_file": expect(body.content).toBe("sample"); break;
    case "messaging_peek": expect(body).toHaveProperty("messages"); break;
    case "research_catalog_describe": expect(body.id).toBe(args.tool); break;
    case "research_catalog_search": expect(body).toHaveProperty("tools"); break;
    case "research_get_task": expect(body).toMatchObject({ id: args.id, state: "completed", output: { title: "Current" } }); break;
    default: throw Error("Missing product assertion " + label);
  }
}

for (const role of roles) it("proves the active application surface for " + role, async () => {
  const compact = process.env.MCP_COMPARE_DIRECTORY === "compact" ||
    (!process.env.MCP_COMPARE_DIRECTORY && (role === "admin" || role === "agent"));
  const exercise: InvocationFixture = { compact, admin: role === "admin", direct: [] };
  const w = await world(false, true, exercise);
  try {
    const { subject, token } = await identity(w, role);
    const index = await metadata();
    const sample = await invocationData(w, role, subject);
    const guards = await conditions(w, token, role);
    const seen = new Set<string>(), traces = new Set<string>();
    const log: { decision: string; receipt: string }[] = [];
    const decide = w.policy.decide;
    w.policy.decide = async (request, signal) => {
      const result = await decide(request, signal);
      log.push({ decision: result.decision, receipt: result.receipt.id });
      return result;
    };
    const action = (name: string, args: Json) => w.rpc(token, "tools/call", { name, arguments: args });
    const blocked: string[] = [], reads: string[] = [], change: string[] = [], credential: string[] = [];
    const untrusted: string[] = [], direct: string[] = [], provider: string[] = [];
    let connected = 0;
    for (const row of inventory.tools) {
      const { id: app, name, effect, scopes, audiences } = row;
      // Bound each window on the independent, frozen Connections clock.
      if (app === "connections" && connected++ % 15 === 0) w.links.state.clock += 61_000;
      const tool = name.slice(app.length + 1);
      const published = index.get(name)!;
      const args = sample(name, published.required);
      const read = effect === "read";
      const base = { name, idempotencyKey: "review." + role + "." + name };
      const fields = { arguments: args };
      const label = role + " " + name;
      const d = log.length, before = w.seen.length;
      const other = [...guards].find(([n]) => n !== name)![1];
      const negative = await action("admetos_read", {
        name, ...fields, ...(read && audiences.includes(role) && { ifReadMatches: other }),
      });
      expect(negative.isError, label).toBe(true);
      if (!audiences.includes(role)) {
        const rejected = await w.call(name, args, token, read ? undefined : base.idempotencyKey);
        expect(rejected.isError, label).toBe(true);
        expect(rejected.structuredContent?.error).toMatchObject({ code: -32602 });
        expect(w.policy.requests.length).toBe(d);
        expect(w.seen.slice(before).filter(r => r.method !== "tools/list")).toEqual([]);
        blocked.push(name);
        continue;
      }
      expect(w.policy.requests.length).toBe(d);
      let refused;
      const readArgs = { name, ...fields, ifReadMatches: guards.get(name) };
      if (read) {
        refused = await action("admetos_read", readArgs);
      } else if (name === "cards_pay") {
        const incapable = await w.call(name, args, token, base.idempotencyKey);
        expect(incapable.isError).toBe(true);
        expect(w.policy.requests.length).toBe(d);
        refused = await w.rpc(token, "tools/call", { name: "admetos_call", arguments: { ...base, ...fields },
          _meta: { [ACCEPT_CREDENTIAL_META]: true } });
        credential.push(name);
      } else {
        const preview = await action("admetos_describe", { ...base, previewChange: fields });
        expect(preview.isError, label).not.toBe(true);
        const check = McpChangeCheck.parse(preview.structuredContent);
        expect(check).toMatchObject({ name, effect, app, suppliesProductKey: published.key, details: { requiredScopes: scopes } });
        const submit = { ...base, ...fields, ifChangeMatches: check.ifChangeMatches };
        const stale = await action("admetos_change", { ...submit, idempotencyKey: base.idempotencyKey + ".other" });
        expect(stale.isError, label).toBe(true);
        expect(w.policy.requests.length).toBe(d);
        refused = await action("admetos_change", submit);
        change.push(name);
      }
      expect(refused.isError, label).toBe(true);
      expect(refused.structuredContent?.error, label).toMatchObject({ code: POLICY_DENIED });
      expect(log.length, label).toBe(d + 1);
      expect(log[d]?.decision).toBe("deny");
      const signed = !read && published.key ? { ...args, idempotencyKey: base.idempotencyKey } : args;
      const expected = {
        principal: { role, id: subject, kind: role === "agent" ? "agent" : "person", org: { id: w.acme.id } },
        action: { app, tool, effect, declared: true, argumentsHash: await mcpDigest(signed) },
      };
      expect(w.policy.requests[d], label).toMatchObject(expected);
      expect(w.policy.requests[d]!.principal.scopes).toEqual(expect.arrayContaining(scopes));
      expect(w.seen.slice(before).filter(r => r.method !== "tools/list"), label).toEqual([]);
      if (!read) continue;

      // Only now allow the exact read. The transport separately checks
      // the destination, operation and permit before invoking any handler.
      exercise.expected = { app, tool };
      const reply = await action("admetos_read", readArgs);
      expect(reply.isError, label).not.toBe(true);
      expect(exercise.expected).toBeUndefined();
      expect(log.length).toBe(d + 2);
      expect(log[d + 1]?.decision).toBe("allow");
      expect(w.policy.requests[d + 1], label).toMatchObject(expected);
      const forwarded = w.seen.slice(before).filter(r => r.method !== "tools/list");
      expect(forwarded, label).toMatchObject([{ app, method: "tools/call", scope: scopes.join(" "), org: w.acme.id,
        receipt: log[d + 1]!.receipt, permit: { purpose: "call", tool, effect } }]);
      expect(reply.structuredContent, label).toBeDefined();
      checkResult(row, reply.structuredContent!, args, role);
      const source = reply._meta?.[UNTRUSTED_OUTPUT_META];
      if (row.output === "untrusted") {
        expect(source, label).toMatchObject({ app, tool, since: expect.any(String) });
        untrusted.push(name);
      } else expect(source, label).toBeUndefined();
      if (app === "connections") {
        if (catalogTool(tool)!.toolkit.via === "direct") direct.push(tool);
        else provider.push(providerToolSlug(tool));
      }
      reads.push(name);
    }
    expect(exercise.direct).toEqual(direct);
    expect(w.links.provider.calls.map(c => c.tool)).toEqual(provider);
    expect(w.seen.filter(r => r.method !== "tools/list")).toHaveLength(reads.length);
    expect(w.policy.requests).toHaveLength(log.length);
    for (const [pos, r] of log.entries()) {
      seen.add(r.receipt);
      traces.add(w.policy.requests[pos]!.context.traceId);
    }
    expect(seen.size).toBe(log.length);
    expect(traces.size).toBe(log.length);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_INVOCATIONS " + JSON.stringify({
      role, blocked, reads, change, credential, untrusted, direct, provider, receipts: seen.size, traces: traces.size,
      denied: log.filter(r => r.decision === "deny").length, deliveries: reads.length,
    }));
  } finally { w.close(); }
}, 120_000);
