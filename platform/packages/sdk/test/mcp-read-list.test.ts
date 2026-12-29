import { expect, it } from "vitest";
import { ACCEPT_CREDENTIAL_META } from "@admetos/contracts";
import { createGatewayClient, planMcpReadChecks, selectPreparedReads, type GatewayReadList } from "../src/mcp-client.js";

const names = Array.from({ length: 64 }, (_, i) => "product-" + i % 12 + "_report." + i);
const list = ["admetos.read-list/v1 person", ...names.map(name => name + " drive:read context:read")].join("\r\n");
const group = (i: number) => "sha256:" + i.toString(16).padStart(64, "0");
const input = (): GatewayReadList => ({ token: "original", principal: "person", list, signal: AbortSignal.timeout(5000) });
const row = (name: string) => ({
  name, state: "listed", effect: "read", ifReadMatches: group(names.indexOf(name)),
  details: { areas: [], output: "untrusted", inputSchema: { type: "object", additionalProperties: false },
    requiredScopes: ["drive:read", "context:read"], principals: ["person"], returnsCredential: false },
});

function fixture(script?: (reads: ReturnType<typeof row>[], index: number) => unknown, tickets = false) {
  const calls: string[][] = [];
  let pending = false;
  const api = createGatewayClient({
    url: "https://mcp.example.org/team", client: { name: "reader", version: "1" },
    acceptCredentials: true,
    fetch: async (url, init) => {
      expect(pending).toBe(false);
      pending = true;
      expect(url).toBe("https://mcp.example.org/team");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer original");
      const { id, method, params } = JSON.parse(String(init?.body));
      expect(method).toBe("tools/call");
      expect(params.name).toBe("admetos_search");
      expect(params._meta[ACCEPT_CREDENTIAL_META]).toBe(false);
      const checked = params.arguments.reads as string[];
      expect(params.arguments).toEqual(tickets ? { reads: checked, includeReadBudget: true } : { reads: checked, includeReadGuards: true });
      calls.push(checked);
      const reads = checked.map(row);
      const structuredContent = script?.(reads, calls.length - 1) ?? { readCheck: 2, complete: true, reads };
      await Promise.resolve();
      pending = false;
      return Response.json({ jsonrpc: "2.0", id, result: { content: [], resultType: "complete", structuredContent } });
    },
  });
  return { api, calls };
}

it("plans all 64 canonical names before sending only their individual check groups", async () => {
  const { api, calls } = fixture();
  const request = input();
  const planned = planMcpReadChecks(names);
  const reviewing = api.prepareReadList(request);
  request.principal = "agent";
  request.list = "";
  request.token = "changed";
  request.signal = AbortSignal.abort();
  const result = await reviewing;
  expect(result.complete).toBe(true);
  expect(result.plan).toEqual(planned);
  expect(result.checkedGroups).toBe(11);
  expect(calls).toEqual(planned.groups.map(g => g.reads));
  expect(result.reads).toEqual([...names].sort().map(name =>
    ({ name, state: "matches", group: calls.findIndex(group => group.includes(name)) })));
  expect(result.prepared?.map(r => r.reads)).toEqual(calls.map(group => group.map(row)));
});

it("selects 1–6 original guards across review groups without I/O in the requested order", async () => {
  const { api, calls } = fixture();
  const report = await api.prepareReadList(input());
  if (!report.complete) throw Error("Expected all review groups to pass");
  const groups = report.prepared;
  for (let n = 1; n <= 6; n++) {
    const requested = [...calls].reverse().slice(0, n).map(names => names.at(-1)!);
    const expected = requested.map(row);
    const selected = selectPreparedReads(report, requested);
    expect(selected).toEqual({ readCheck: 2, complete: true, reads: expected });
    const first = selected.reads[0]!;
    if (first.state !== "listed") throw Error("Expected a listed read");
    first.details.requiredScopes!.pop();
    first.ifReadMatches = group(511);
    selected.reads.reverse();
    expect(selectPreparedReads(report, requested).reads).toEqual(expected);
  }
  const observed = groups[0]!.reads[0]!;
  if (observed.state !== "listed") throw Error("Expected a listed read");
  expect(() => { observed.ifReadMatches = group(512); }).toThrow(TypeError);
  expect(() => { observed.details.inputSchema.type = "array"; }).toThrow(TypeError);
  expect(() => report.plan.groups.pop()).toThrow(TypeError);
  expect(() => { report.reads[0]!.state = "changed"; }).toThrow(TypeError);
  expect(calls).toHaveLength(11);
});

it("never assembles a selection from other reviews, invented checks or names outside the review", async () => {
  const { api, calls } = fixture();
  const report = await api.prepareReadList(input());
  const own = names[0]!;
  const other = await api.prepareReadList({ ...input(), list: "admetos.read-list/v1 person\n" + names[1] + " drive:read context:read" });
  for (const copy of [{ ...report }, structuredClone(report), new Proxy(report, {}), Object.create(report)]) {
    expect(() => selectPreparedReads(copy, [own])).toThrow(TypeError);
  }
  for (const selection of [[], [own, own], [own, "other_read"], names.slice(0, 7), ["product-0.report.0"],
    ["admetos_read"], [own, "adm_private"], new Array(2)]) {
    expect(() => selectPreparedReads(report, selection)).toThrow(TypeError);
  }
  expect(() => selectPreparedReads(other, [own])).toThrow(TypeError);
  expect(calls).toHaveLength(12);
});

it("withholds the entire plan's comparison values at the first changed or missing group", async () => {
  for (const reason of ["scope", "extra", "principal", "unavailable", "schema_omitted"]) {
    const { api, calls } = fixture((reads, index) => {
      if (index !== 1) return;
      const first = reads[0]!;
      if (reason === "scope") first.details.requiredScopes.reverse().pop();
      else if (reason === "extra") first.details.requiredScopes.push("messaging:read");
      else if (reason === "principal") first.details.principals = ["agent"];
      else return { readCheck: 2, complete: false, reads: [
        { name: first.name, state: reason, ...(reason === "schema_omitted" ? { effect: "read" } : {}) }, ...reads.slice(1),
      ] };
    });
    const result = await api.prepareReadList(input());
    expect(result).toMatchObject({ complete: false, checkedGroups: 2 });
    expect(calls).toHaveLength(2);
    expect(result).not.toHaveProperty("prepared");
    expect(() => selectPreparedReads(result, calls[0]!)).toThrow(TypeError);
    expect(JSON.stringify(result)).not.toContain("sha256:");
    const changed = calls[1]![0];
    for (const { name, group, state } of result.reads) {
      const error = ["scope", "extra", "principal"].includes(reason) ? "changed" : reason;
      expect(state).toBe(name === changed ? error : group > 1 ? "not_checked" : "matches");
    }
  }
});

it("does not attempt a prefix of an invalid, overbroad or wrong-caller list", async () => {
  const { api, calls } = fixture();
  for (const file of [
    "", list.replace("person", "agent"), list.replace("drive:read", "cards:pay"),
    list.replace(names[63]!, names[0]!), list.replace(names[63]!, "newapp_other"),
    list.replace(names[63]!, "adm_value"), list.replace(names[63]!, "ok_adm_value"), list + "\nextra_read drive:read",
    list + "\noption {\"name\":\"product-1\"}", list.slice(0, -3),
  ]) await expect(api.prepareReadList({ ...input(), list: file })).rejects.toThrow(TypeError);
  await expect(api.prepareReadList({ ...input(), signal: AbortSignal.abort() })).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

it("rejects a repeated guard across groups, an uncertain reply or cancellation without retry or fallback", async () => {
  for (const reason of ["duplicate", "downgrade", "uncertain", "stop"]) {
    const controller = new AbortController();
    const { api, calls } = fixture((reads, index) => {
      if (index !== 1) return;
      if (reason === "duplicate") reads[0]!.ifReadMatches = row(calls[0]![0]!).ifReadMatches;
      if (reason === "uncertain") throw new Error("Interrupted");
      if (reason === "stop") controller.abort();
      if (reason === "downgrade") return { readCheck: 1, complete: true, reads };
    });
    await expect(api.prepareReadList({ ...input(), signal: controller.signal })).rejects.toThrow();
    expect(calls).toHaveLength(2);
  }
});

const ticketList = (n = 12) => ({ ...input(), list: list.split("\r\n").slice(0, n + 1).join("\n") });
const tickets = (reads: ReturnType<typeof row>[]) => ({
  reads, readCheck: 3, complete: true, fits: true, budget: { mode: "per_tool", spent: [] },
});

it("preserves both budget queries but restricts selection to the ticket-aware planner", async () => {
  const { api, calls } = fixture(tickets, true);
  const report = await api.prepareTicketList(ticketList());
  expect(report).toMatchObject({ complete: true, checkedGroups: 2, requireAllTickets: true, ticketMode: "per_tool" });
  expect(report.plan.groups).toEqual(calls.map(reads => ({ reads, includeReadBudget: true })));
  expect(report.prepared).toHaveLength(2);
  expect(Object.isFrozen(report.prepared?.[1]?.reads)).toBe(true);
  expect(() => selectPreparedReads(report as never, calls[0]!)).toThrow(TypeError);
});

it.each(["checks", "unmetered", "spent", "insufficient", "shared_split", "mode_changed"] as const)(
  "withholds every guard, stops on %s and cannot produce a plan", async issue => {
    const { api, calls } = fixture((reads, index) => {
      const reply = tickets(reads);
      if (issue === "shared_split" || issue === "insufficient") {
        const fits = issue === "shared_split";
        return { ...reply, fits, budget: { mode: "shared", available: reads.length - Number(!fits) } };
      }
      if (issue === "unmetered") return { ...reply, budget: { mode: "no_ticket_limit" } };
      if (index === 0) return reply;
      if (issue === "spent") return { ...reply, fits: false, budget: { mode: "per_tool", spent: [reads[0]!.name] } };
      if (issue === "mode_changed") return { ...reply, budget: { mode: "shared", available: reads.length } };
      reads[0]!.details.requiredScopes.pop();
      return reply;
    }, true);
    const report = await api.prepareTicketList(ticketList());
    const count = ["checks", "spent", "mode_changed"].includes(issue) ? 2 : 1;
    expect(calls).toHaveLength(count);
    expect(report).toMatchObject({ complete: false, requireAllTickets: true, checkedGroups: count, ticketIssue: issue });
    expect(report).not.toHaveProperty("prepared");
    expect(JSON.stringify(report)).not.toMatch(/sha256:|ifReadMatches|original/);
    expect(report.reads.filter(r => r.state === "not_checked")).toHaveLength(count === 1 ? 6 : 0);
    expect(() => api.reviewReadPlan({ report, reads: calls[0]!.map(name => ({ name })) })).toThrow(TypeError);
    expect(Object.isFrozen(report)).toBe(true);
  });

it("rejects invalid widths and lists locally, and never falls back on unsupported or inconsistent checks", async () => {
  const { api, calls } = fixture(tickets, true);
  for (const params of [ticketList(1), ticketList(13), { ...ticketList(), principal: "agent" as const }]) {
    await expect(api.prepareTicketList(params)).rejects.toThrow(TypeError);
  }
  expect(calls).toHaveLength(0);
  for (const reason of ["v2", "fits", "order", "guard"]) {
    let saved = "";
    const bad = fixture((reads, index) => {
      if (!index) saved = reads[0]!.ifReadMatches;
      else if (reason === "v2") return { reads, readCheck: 2, complete: true };
      else if (reason === "fits") return { ...tickets(reads), fits: false };
      else if (reason === "order") reads.reverse();
      else reads[0]!.ifReadMatches = saved;
      return tickets(reads);
    }, true);
    await expect(bad.api.prepareTicketList(ticketList())).rejects.toThrow();
    expect(bad.calls).toHaveLength(2);
  }
});
