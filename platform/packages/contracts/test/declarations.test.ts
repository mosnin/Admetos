import { describe, expect, it } from "vitest";
import {
  AppManifest,
  PolicyAction,
  ToolPolicyDeclaration,
  RECEIPT_ID_HEADER,
  ReceiptId,
  buildCompensatingCall,
  callCardinality,
  callFacts,
  readCallPointer,
  compensationFor,
  declarationTightens,
  declaredArguments,
  effectiveDeclaration,
  manifestProblems,
  toolDeclarationProblems,
  CallCompensatedData,
  FLOOR_RULES,
  MCP_EVENT_TYPES,
  POLICY_VERSION,
  PolicyRequest,
  changedFields,
  floorRules,
  isPlatformPublisher,
  journalUrn,
  writtenFields,
  missingWrittenField,
  strongEtag,
  ToolObserve,
  CONNECTIONS_CATALOG,
  connectionsToolDeclarations,
  DRIVE_TOOLS,
  CARD_TOOLS,
} from "../src/index.js";

/** Scalar's send, with every new field: what an outbound email declares. */
const send = ToolPolicyDeclaration.parse({
  name: "send_email",
  effect: "external",
  target: { argument: "contact" },
  cardinality: { recipients: { argument: "to", max: 50 } },
  facts: [
    { name: "recipientDomain", argument: "to", type: "domain" },
    { name: "template", argument: "template", type: "id" },
    { name: "tone", argument: "tone", type: "enum", values: ["warm", "formal"] },
  ],
  compensation: "none",
  output: "trusted",
});
const create = ToolPolicyDeclaration.parse({
  name: "create_task",
  effect: "write",
  compensation: { tool: "delete_task", arguments: { id: "/result/id" } },
  observe: { tool: "get_task", arguments: { id: "/result/id" } },
});
const del = ToolPolicyDeclaration.parse({ name: "delete_task", effect: "destructive", target: { argument: "id" }, compensation: "manual" });
const get = ToolPolicyDeclaration.parse({ name: "get_task", effect: "read", target: { argument: "id" }, output: "untrusted" });

describe("the new tool fields", () => {
  it("parse, and every one stays optional", () => {
    expect(send.facts?.map((f) => f.name)).toEqual(["recipientDomain", "template", "tone"]);
    expect(ToolPolicyDeclaration.parse({ name: "x", effect: "write" })).toEqual({ name: "x", effect: "write" });
    expect(toolDeclarationProblems([send, create, del, get])).toEqual([]);
  });

  it("refuse a fact that is free text, badly named, or an enum without values", () => {
    const fact = (f: object) => ToolPolicyDeclaration.safeParse({ name: "x", effect: "write", facts: [f] }).success;
    expect(fact({ name: "body", argument: "body", type: "text" })).toBe(false);
    expect(fact({ name: "Recipient", argument: "to", type: "domain" })).toBe(false);
    expect(fact({ name: "tone", argument: "tone", type: "enum" })).toBe(false);
    expect(fact({ name: "count", argument: "n", type: "count", values: ["1"] })).toBe(false);
    const nine = Array.from({ length: 9 }, (_, i) => ({ name: `f${i}`, argument: `a${i}`, type: "id" }));
    expect(ToolPolicyDeclaration.safeParse({ name: "x", effect: "write", facts: nine }).success).toBe(false);
  });

  it("refuse an empty or unbounded cardinality, a pointer outside the call, and an unknown output", () => {
    const parse = (over: object) => ToolPolicyDeclaration.safeParse({ name: "x", effect: "write", ...over }).success;
    expect(parse({ cardinality: {} })).toBe(false);
    expect(parse({ cardinality: { records: 0 } })).toBe(false);
    expect(parse({ cardinality: { records: 1_000_000 } })).toBe(false);
    expect(parse({ cardinality: { records: 25 } })).toBe(true);
    expect(parse({ compensation: { tool: "undo", arguments: { id: "/context/id" } } })).toBe(false);
    expect(parse({ compensation: { tool: "undo", arguments: { id: "result.id" } } })).toBe(false);
    expect(parse({ compensation: "later" })).toBe(false);
    expect(parse({ output: "safe" })).toBe(false);
  });

  it("list the arguments they read, decoding pointers", () => {
    expect(declaredArguments(send).map((a) => `${a.field}=${a.argument}`)).toEqual([
      "target=contact",
      "cardinality.recipients=to",
      "facts.recipientDomain=to",
      "facts.template=template",
      "facts.tone=tone",
    ]);
    const odd = ToolPolicyDeclaration.parse({ name: "x", effect: "write", compensation: { tool: "y", arguments: { path: "/arguments/a~1b", id: "/result/id" } } });
    expect(declaredArguments(odd)).toEqual([{ field: "compensation.arguments.path", argument: "a/b" }]);
  });
});

describe("declarations taken together", () => {
  it("refuse a call shape on a read, recipients on a tool that sends nothing, and a count read from the target", () => {
    const read = ToolPolicyDeclaration.parse({ name: "r", effect: "read", cardinality: { records: 5 }, compensation: "none" });
    const write = ToolPolicyDeclaration.parse({ name: "w", effect: "write", target: { argument: "ids" }, cardinality: { recipients: 3, records: { argument: "ids" } } });
    expect(toolDeclarationProblems([read, write])).toEqual([
      "mcp.tools.r.cardinality: a read changes nothing",
      "mcp.tools.r.compensation: a read changes nothing",
      "mcp.tools.w.cardinality.recipients: only a tool whose effect is external reaches recipients",
      "mcp.tools.w.cardinality.records: reads the target argument, which holds one record",
    ]);
  });

  it("refuse a fact named twice", () => {
    const twice = ToolPolicyDeclaration.parse({ name: "w", effect: "write", facts: [{ name: "a", argument: "x", type: "id" }, { name: "a", argument: "y", type: "id" }] });
    expect(toolDeclarationProblems([twice])).toEqual(["mcp.tools.w.facts: each name once"]);
  });

  it("hold the inverse and the observer to tools of the same manifest with the right effect", () => {
    expect(toolDeclarationProblems([create])).toEqual([
      "mcp.tools.create_task.compensation: delete_task is not in mcp.tools",
      "mcp.tools.create_task.observe: get_task is not in mcp.tools",
    ]);
    const readInverse = { ...del, effect: "read" as const, compensation: undefined };
    const writeObserver = { ...get, effect: "write" as const };
    expect(toolDeclarationProblems([create, readInverse, writeObserver])).toEqual([
      "mcp.tools.create_task.compensation: delete_task is a read and changes nothing back",
      "mcp.tools.create_task.observe: get_task is write, not read",
    ]);
    const external = { ...del, effect: "external" as const };
    expect(toolDeclarationProblems([create, external, get])).toEqual(["mcp.tools.create_task.compensation: delete_task is external; taking a call back must stay inside the app"]);
  });

  it("reach the manifest's own problems", () => {
    const m = AppManifest.parse({
      manifestVersion: 1,
      id: "operate",
      name: "Operate",
      description: "Work",
      homepage: "https://operate.example.com",
      publisher: { name: "Operate", url: "https://operate.example.com" },
      auth: { redirectUris: ["https://operate.example.com/cb"], scopes: ["openid"] },
      mcp: { url: "https://operate.example.com/mcp", tools: [create] },
    });
    expect(manifestProblems(m)).toContain("mcp.tools.create_task.compensation: delete_task is not in mcp.tools");
  });
});

describe("pinning the new fields", () => {
  it("never lets a new or changed fact through without an admin", () => {
    const more = { ...send, facts: [...send.facts!, { name: "subject", argument: "subject", type: "id" as const }] };
    expect(declarationTightens(send, more)).toBe(false);
    expect(effectiveDeclaration(send, more).facts).toEqual(send.facts);
    const changed = { ...send, facts: [{ name: "recipientDomain", argument: "cc", type: "domain" as const }] };
    expect(declarationTightens(send, changed)).toBe(false);
    expect(effectiveDeclaration(send, changed).facts).toBeUndefined();
    const fewer = { ...send, facts: send.facts!.slice(0, 1) };
    expect(declarationTightens(send, fewer)).toBe(true);
    expect(effectiveDeclaration(send, fewer).facts).toEqual(fewer.facts);
  });

  it("holds cardinality and the observer to what was pinned", () => {
    expect(declarationTightens(send, { ...send, cardinality: { recipients: { argument: "to", max: 5000 } } })).toBe(false);
    expect(declarationTightens(create, { ...create, observe: { tool: "get_task", arguments: { id: "/arguments/id" } } })).toBe(false);
    expect(effectiveDeclaration(send, { ...send, cardinality: undefined }).cardinality).toBeUndefined();
  });

  it("lets a compensation be dropped or given up, never swapped for another call", () => {
    expect(declarationTightens(create, { ...create, compensation: "manual" })).toBe(true);
    expect(declarationTightens(create, { ...create, compensation: undefined })).toBe(true);
    expect(declarationTightens(create, { ...create, compensation: { tool: "archive_task", arguments: { id: "/result/id" } } })).toBe(false);
    expect(declarationTightens(del, { ...del, compensation: { tool: "restore_task", arguments: { id: "/arguments/id" } } })).toBe(false);
    expect(effectiveDeclaration(create, { ...create, compensation: "manual" }).compensation).toBeUndefined();
    expect(effectiveDeclaration(create, create).compensation).toEqual(create.compensation);
  });

  it("trusts output only where the pin and the app both say trusted", () => {
    expect(declarationTightens(get, { ...get, output: "trusted" })).toBe(false);
    expect(declarationTightens({ ...get, output: undefined }, { ...get, output: "trusted" })).toBe(false);
    expect(declarationTightens(send, { ...send, output: "untrusted" })).toBe(true);
    expect(effectiveDeclaration(send, { ...send, output: undefined }).output).toBe("untrusted");
    expect(effectiveDeclaration(send, send).output).toBe("trusted");
  });

  it("drops every new field when the app drops the tool", () => {
    const gone = effectiveDeclaration(send, undefined);
    expect(gone).toEqual({ name: "send_email", effect: "external", target: { argument: "contact" }, output: "untrusted" });
  });

  it("changes nothing for a declaration that uses none of them", () => {
    const plain = ToolPolicyDeclaration.parse({ name: "x", effect: "write", target: { argument: "id" } });
    expect(declarationTightens(plain, plain)).toBe(true);
    expect(effectiveDeclaration(plain, plain)).toEqual(plain);
  });
});

describe("a call's facts and cardinality (ADR 0031 decision 2)", () => {
  it("reads each declared fact from its argument, typed, and a domain from an address", () => {
    expect(callFacts(send, { to: ["Ada@Example.com", "bob@example.com"], template: "tpl_42", tone: "warm", body: "secret" })).toEqual([
      { name: "recipientDomain", type: "domain", value: "example.com" },
      { name: "template", type: "id", value: "tpl_42" },
      { name: "tone", type: "enum", value: "warm" },
    ]);
    expect(callFacts(send, { to: "ada@example.com" })).toEqual([{ name: "recipientDomain", type: "domain", value: "example.com" }]);
  });

  it("leaves out a value that is missing, of the wrong type or not one value, never guesses one", () => {
    expect(callFacts(send, { to: ["ada@example.com", "bob@other.example"] })).toBeUndefined();
    expect(callFacts(send, { to: ["ada@example.com", "not an address"], template: "two words", tone: "angry" })).toBeUndefined();
    expect(callFacts(send, { to: [], template: 42 })).toBeUndefined();
    expect(callFacts(undefined, { to: "ada@example.com" })).toBeUndefined();
    const counted = ToolPolicyDeclaration.parse({ name: "t", effect: "write", facts: [{ name: "count", argument: "n", type: "count" }, { name: "credits", argument: "c", type: "amount" }] });
    expect(callFacts(counted, { n: 3, c: 1.5 })).toEqual([{ name: "count", type: "count", value: 3 }]);
    expect(callFacts(counted, { n: -1, c: "100" })).toBeUndefined();
  });

  it("counts records and recipients as declared, one record by default, nothing on a read", () => {
    expect(callCardinality(send, { to: ["a@example.com", "b@example.com"] })).toEqual({ records: 1, recipients: 2 });
    expect(callCardinality(send, { to: Array.from({ length: 51 }, () => "a@example.com") })).toEqual({ records: 1 });
    expect(callCardinality(create, {})).toEqual({ records: 1 });
    const bulk = ToolPolicyDeclaration.parse({ name: "bulk", effect: "write", cardinality: { records: { argument: "ids" }, recipients: 3 } });
    expect(callCardinality(bulk, { ids: ["a", "b", "c", "d"] })).toEqual({ records: 4, recipients: 3 });
    expect(callCardinality(bulk, { ids: "a" })).toEqual({ recipients: 3 });
    expect(callCardinality({ name: "r", effect: "read" }, {})).toBeUndefined();
    expect(callCardinality(undefined, {})).toBeUndefined();
  });

  it("is part of the policy request's action", () => {
    const action = {
      app: "scalar",
      tool: "send_email",
      effect: "external",
      irreversible: true,
      areas: [],
      declared: true,
      argumentsHash: `sha256:${"a".repeat(64)}`,
      facts: callFacts(send, { to: "ada@example.com", tone: "formal" }),
      cardinality: callCardinality(send, { to: "ada@example.com" }),
    };
    expect(PolicyAction.parse(action).facts).toEqual([
      { name: "recipientDomain", type: "domain", value: "example.com" },
      { name: "tone", type: "enum", value: "formal" },
    ]);
    expect(PolicyAction.safeParse({ ...action, facts: [{ name: "recipientDomain", type: "domain", value: "not a domain" }] }).success).toBe(false);
    expect(PolicyAction.safeParse({ ...action, facts: [{ name: "Not a name", type: "id", value: "x" }] }).success).toBe(false);
    expect(PolicyAction.safeParse({ ...action, facts: [{ name: "a", type: "id", value: "x" }, { name: "a", type: "id", value: "y" }] }).success).toBe(false);
  });
});

describe("who takes a call back", () => {
  // Operate serves create_task to agents and to people, but delete_task to agents only.
  const create = ToolPolicyDeclaration.parse({
    name: "create_task",
    effect: "write",
    compensation: { tool: "delete_task", arguments: { taskId: "/result" } },
  });
  const agent = new Set(["create_task", "delete_task"]);
  const person = new Set(["create_task"]);

  it("runs the inverse only as a principal the app serves it to, and leaves it to a person otherwise", () => {
    expect(compensationFor(create, (t) => agent.has(t))).toBe("inverse");
    expect(compensationFor(create, (t) => person.has(t))).toBe("manual");
  });

  it("keeps what the declaration says when there is no inverse to serve", () => {
    const served = () => true;
    expect(compensationFor({ effect: "write", compensation: "manual" }, served)).toBe("manual");
    expect(compensationFor({ effect: "destructive", compensation: "none" }, served)).toBe("none");
    expect(compensationFor({ effect: "write" }, served)).toBe("none");
    expect(compensationFor(undefined, served)).toBe("none");
    expect(compensationFor({ effect: "read", compensation: create.compensation }, served)).toBe("none");
  });

  it("names the receipt header, with a shape and nothing more", () => {
    expect(RECEIPT_ID_HEADER).toBe("admetos-receipt-id");
    expect(ReceiptId.safeParse("pdr_01JX3K9V2M").success).toBe(true);
    for (const bad of ["", "has space", "a\nb", "x".repeat(101), "<script>"]) expect(ReceiptId.safeParse(bad).success).toBe(false);
  });
});

describe("compensation pointers into a call's result (ADR 0032)", () => {
  const call = { arguments: { repo: "site", "a/b": "slash", "t~x": "tilde" }, result: { data: { number: 42, items: [{ id: "first" }, { id: "second" }], none: null } } };

  it("reads arguments and results, with RFC 6901 escapes and array indexes", () => {
    expect(readCallPointer("/arguments/repo", call)).toBe("site");
    expect(readCallPointer("/arguments/a~1b", call)).toBe("slash");
    expect(readCallPointer("/arguments/t~0x", call)).toBe("tilde");
    expect(readCallPointer("/result/data/number", call)).toBe(42);
    expect(readCallPointer("/result/data/items/1/id", call)).toBe("second");
    expect(readCallPointer("/result/data/items/01/id", call)).toBeUndefined();
    expect(readCallPointer("/result/data/items/-/id", call)).toBeUndefined();
    expect(readCallPointer("/result/data/missing", call)).toBeUndefined();
    // Only own properties: a pointer cannot reach through the prototype.
    expect(readCallPointer("/result/data/constructor", call)).toBeUndefined();
    expect(readCallPointer("/result/data/__proto__", call)).toBeUndefined();
    expect(readCallPointer("/elsewhere/x", call)).toBeUndefined();
  });

  it("builds the inverse whole or not at all", () => {
    expect(buildCompensatingCall({ tool: "close", arguments: { repo: "/arguments/repo", number: "/result/data/number" } }, call)).toEqual({ ok: true, call: { tool: "close", arguments: { repo: "site", number: 42 } } });
    expect(buildCompensatingCall({ tool: "close", arguments: { repo: "/arguments/repo", number: "/result/data/none" } }, call)).toEqual({ ok: false, unresolved: "/result/data/none" });
    // A failed call has no result: anything pointing into it is unresolved.
    expect(buildCompensatingCall({ tool: "close", arguments: { number: "/result/data/number" } }, { arguments: {} })).toEqual({ ok: false, unresolved: "/result/data/number" });
  });
});

describe("what a call left behind (ADR 0032 decision 5)", () => {
  const call = { arguments: { owner: "acme", repo: "site", title: "Fix", head: "fix", body: undefined }, result: { data: { number: 17, title: "Fix" } } };
  const declared = { tool: "get_pr", arguments: { number: "/result/data/number" }, fields: { "/result/data/title": "/result/data/title", "/result/data/head/ref": "/arguments/head", "/result/data/body": "/arguments/body" } };
  const same = (f: { value: unknown }, now: unknown) => JSON.stringify(f.value) === JSON.stringify(now);

  it("reads the declared fields from the call, leaving out what it did not write", () => {
    expect(writtenFields(declared, call)).toEqual([
      { at: "/result/data/title", value: "Fix", required: true },
      { at: "/result/data/head/ref", value: "fix", required: true },
    ]);
  });

  it("passes on only a strong version tag, the one If-Match can match", () => {
    expect(strongEtag('"v2"')).toBe('"v2"');
    for (const bad of ['W/"v2"', "v2", '"v2', '"a\"b"', `"${"x".repeat(300)}"`, '"v2"\r\nx: y', 7, undefined]) expect(strongEtag(bad)).toBeUndefined();
    expect(ToolObserve.safeParse({ tool: "get", arguments: {}, precondition: "etag" }).success).toBe(true);
    expect(ToolObserve.safeParse({ tool: "get", arguments: {}, precondition: "version" }).success).toBe(false);
  });

  it("names a field the call's own answer should have given and did not", () => {
    expect(missingWrittenField(declared, call)).toBeUndefined();
    const short = { ...declared, fields: { ...declared.fields, "/result/data/state": "/result/data/state" } };
    expect(missingWrittenField(short, call)).toBe("/result/data/state");
    // An argument left out was not written, so it is not missing.
    expect(missingWrittenField({ ...declared, fields: { "/result/data/body": "/arguments/body" } }, call)).toBeUndefined();
  });

  it("is declared for every first-party tool that has an inverse, so none is left unchecked", () => {
    for (const tools of [DRIVE_TOOLS, CARD_TOOLS]) {
      for (const tool of tools) {
        if (typeof tool.compensation !== "object") continue;
        expect(Object.keys(tool.observe?.fields ?? {}).length, tool.name).toBeGreaterThan(0);
        expect(tools.find((t) => t.name === tool.observe!.tool)?.effect, tool.name).toBe("read");
      }
    }
  });

  it("is declared for every connector tool that has an inverse, read through a read of its own toolkit", () => {
    let n = 0;
    for (const toolkit of CONNECTIONS_CATALOG) {
      for (const tool of toolkit.tools) {
        if (typeof tool.compensation !== "object") continue;
        n++;
        expect(tool.observe, tool.name).toBeDefined();
        expect(Object.keys(tool.observe!.fields ?? {}).length, tool.name).toBeGreaterThan(0);
        const reader = toolkit.tools.find((t) => t.name === tool.observe!.tool);
        expect(reader?.effect, `${tool.name} observes ${tool.observe!.tool}`).toBe("read");
        // The inverse is a tool of the same toolkit the gateway serves.
        expect(toolkit.tools.some((t) => t.name === (tool.compensation as { tool: string }).tool), tool.name).toBe(true);
      }
    }
    expect(n).toBeGreaterThanOrEqual(4);
    const decl = connectionsToolDeclarations();
    expect(decl.find((d) => d.name === "gmail_move_to_trash")).toMatchObject({
      compensation: { tool: "gmail_untrash_message" },
      observe: { tool: "gmail_fetch_message_by_message_id", fields: { "/result/data/labelIds": "/result/data/labelIds" } },
    });
    // Cloudflare's connector answers the record itself as `data`: the inverse and the check read it there.
    const dns = decl.find((d) => d.name === "cloudflare_create_dns_record")!;
    const made = { arguments: { zone_id: "z1", type: "TXT", name: "a.example.com", content: "v=1" }, result: { data: { id: "rec1", type: "TXT", name: "a.example.com", content: "\"v=1\"", ttl: 1, proxied: false } } };
    expect(buildCompensatingCall(dns.compensation as never, made)).toEqual({ ok: true, call: { tool: "cloudflare_delete_dns_record", arguments: { zone_id: "z1", record_id: "rec1" } } });
    expect(missingWrittenField(dns.observe!, made)).toBeUndefined();
    expect(decl.find((d) => d.name === "gmail_untrash_message")).toMatchObject({ compensation: { tool: "gmail_move_to_trash" }, observe: { tool: "gmail_fetch_message_by_message_id" } });
  });

  it("compares only those fields: other changes leave it untouched", () => {
    const written = writtenFields(declared, call);
    expect(changedFields(written, { data: { title: "Fix", head: { ref: "fix" }, state: "open", comments: 4 } }, same)).toEqual([]);
    expect(changedFields(written, { data: { title: "Fix it properly", head: { ref: "fix" } } }, same)).toEqual(["/result/data/title"]);
    // A declared field the record no longer shows has changed.
    expect(changedFields(written, { data: { title: "Fix" } }, same)).toEqual(["/result/data/head/ref"]);
  });

  it("without fields, compares each argument by name where the record shows it", () => {
    const written = writtenFields({ tool: "get_task", arguments: { id: "/result/id" } }, { arguments: { title: "a", "x/y": 1 }, result: { id: "t1" } });
    expect(written).toEqual([
      { at: "/result/title", value: "a", required: false },
      { at: "/result/x~1y", value: 1, required: false },
    ]);
    expect(changedFields(written, { id: "t1", title: "a" }, same)).toEqual([]);
    expect(changedFields(written, { id: "t1", title: "b", "x/y": 1 }, same)).toEqual(["/result/title"]);
  });

  it("refuses a field pointer outside the observed result", () => {
    const bad = ToolPolicyDeclaration.safeParse({ name: "create_task", effect: "write", observe: { tool: "get_task", arguments: { id: "/result/id" }, fields: { "/arguments/title": "/arguments/title" } } });
    expect(bad.success).toBe(false);
    const ok = ToolPolicyDeclaration.parse({ name: "create_task", effect: "write", observe: { tool: "get_task", arguments: { id: "/result/id" }, fields: { "/result/title": "/arguments/title" } } });
    expect(declaredArguments(ok)).toContainEqual({ field: "observe.fields./result/title", argument: "title" });
  });
});

describe("taking back someone else's call (ADR 0032, amended)", () => {
  const request = (principal: { kind: "person" | "agent"; id: string; role: "owner" | "admin" | "member" | "agent" }, of: { kind: "person" | "agent"; id: string }) =>
    PolicyRequest.parse({
      version: POLICY_VERSION,
      principal: { ...principal, org: { id: "org_1", slug: "acme" }, scopes: [], delegation: [] },
      action: { app: "connections", tool: "github_close_pull_request", effect: "write", irreversible: false, areas: [], declared: true, argumentsHash: `sha256:${"a".repeat(64)}` },
      context: { traceId: "1".repeat(32), at: "2026-12-08T00:00:00.000Z", compensates: { call: `jrn_${"a".repeat(26)}`, principal: of } },
    });
  const agent = { kind: "agent" as const, id: "agt_rogue" };

  it("lets the caller take back their own call", () => {
    expect(floorRules(request({ ...agent, role: "agent" }, agent)).decision).toBe("allow");
  });

  it("lets an owner or admin, or the agent's owner, take back an agent's call", () => {
    expect(floorRules(request({ kind: "person", id: "usr_admin", role: "admin" }, agent)).decision).toBe("allow");
    expect(floorRules(request({ kind: "person", id: "usr_owner", role: "owner" }, agent)).decision).toBe("allow");
    expect(floorRules(request({ kind: "person", id: "usr_m", role: "member" }, agent), { ownsAgent: true }).decision).toBe("allow");
  });

  it("refuses anyone else, and a person's call to anyone but that person", () => {
    const refused = (d: ReturnType<typeof floorRules>) => d.decision === "deny" && d.reasons[0]?.code === FLOOR_RULES.undoForAnother;
    expect(refused(floorRules(request({ kind: "person", id: "usr_m", role: "member" }, agent)))).toBe(true);
    expect(refused(floorRules(request({ kind: "agent", id: "agt_other", role: "agent" }, agent), { ownsAgent: true }))).toBe(true);
    expect(refused(floorRules(request({ kind: "person", id: "usr_admin", role: "admin" }, { kind: "person", id: "usr_x" })))).toBe(true);
  });
});

describe("call.compensated (ADR 0032 decision 7)", () => {
  const data = {
    org: "org_1",
    call: `jrn_${"b".repeat(26)}`,
    app: "connections",
    tool: "github_create_pull_request",
    inverse: "github_close_pull_request",
    outcome: "compensated",
    of: { kind: "agent", id: "agt_rogue" },
    by: { kind: "person", id: "usr_admin" },
    receipt: "pdr_1",
  };

  it("is published by the gateway as a platform publisher, about the call", () => {
    expect(MCP_EVENT_TYPES.callCompensated).toBe("com.admetos.mcp.call.compensated");
    expect(isPlatformPublisher("mcp")).toBe(true);
    expect(journalUrn(data.call)).toBe(`urn:admetos:mcp:call:${data.call}`);
  });

  it("carries ids and nothing else", () => {
    expect(CallCompensatedData.parse(data)).toEqual(data);
    expect(CallCompensatedData.safeParse({ ...data, arguments: { title: "x" } }).success).toBe(false);
    expect(CallCompensatedData.safeParse({ ...data, reason: "The record was edited" }).success).toBe(false);
  });
});
