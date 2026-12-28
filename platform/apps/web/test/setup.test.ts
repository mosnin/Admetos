// Setup (/welcome): what it saves, what it reports back, and how the sidebar's Get started reads it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrandLogo } from "../src/components/brand-logo";
import { describe, expect, it } from "vitest";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { composeClient } from "../src/client/port";
import { toSetupResult } from "../worker/shapes";
import { LEDGER_LINE } from "../src/lib/onboarding/ledger";
import { appName } from "../src/lib/format";
import { installFor, PRODUCTS } from "../src/lib/onboarding/products";
import { SETUP_STEPS, stepsDone } from "../src/lib/onboarding/steps";

const input = { workspaceName: "Northwind", products: ["operate", "podium"], agent: { name: "Scout", orb: 3 }, client: "codex" as const, invites: ["ada@example.com"] };

describe("setup", () => {
  it("offers the ecosystem's products, by their registry names", () => {
    expect(PRODUCTS.map((p) => p.name)).toContain("Operate");
    expect(PRODUCTS).toHaveLength(10);
    expect(PRODUCTS.filter((p) => p.id === "pipes")).toMatchObject([{ name: "Fabric1" }]);
    expect(appName("pipes")).toBe("Fabric1");
  });

  it("renders the Fabric1 weave at the registered slug without rescaling vendor artwork", () => {
    const logo = (brand: string) => renderToStaticMarkup(createElement(BrandLogo, { brand }));
    expect(logo("pipes")).toContain('viewBox="0 0 224 224"');
    expect(logo("pipes")).toContain('fill="currentColor"');
    expect(logo("github")).toContain('viewBox="0 0 24 24"');
  });

  it("a new workspace starts with nothing done", async () => {
    const s = await fakeClient("new").setup();
    expect(s.done).toBe(false);
    expect(Object.values(stepsDone(s)).filter(Boolean)).toHaveLength(0);
  });

  it("saves once per intent and reads back what it did", async () => {
    const c = fakeClient("new");
    const a = await c.saveSetup(input, "k1");
    const b = await c.saveSetup(input, "k1");
    expect(b).toBe(a);
    expect(a.state.done).toBe(true);
    expect(a.state.agent).toMatchObject({ name: "Scout", orb: 3 });
    expect(a.ledger.map((l) => LEDGER_LINE[l.code](l.value))).toEqual([
      "Named the workspace Northwind",
      "Turned on Operate and Podium",
      "Made Scout, your first agent",
      "Gave Codex your workspace's address",
      "Invited ada@example.com",
    ]);
    expect(Object.values(stepsDone(a.state)).every(Boolean)).toBe(true);
    expect((await c.agents())[0]).toMatchObject({ name: "Scout", orb: 3 });
    expect((await c.viewer()).workspace.name).toBe("Northwind");
    expect(SETUP_STEPS).toHaveLength(5);
  });

  it("connects a client with the workspace's one address", () => {
    expect(installFor("claude", "https://mcp.admetos.org/acme").command).toBe("claude mcp add --transport http admetos https://mcp.admetos.org/acme");
  });

  it("is live in production: reads and saves through the app's own /api, once per intent key", async () => {
    const calls: { url: string; method: string; key: string | null; body: unknown }[] = [];
    const state = { done: true, workspaceName: "Northwind", products: ["operate"], agent: { id: "agt_x1234567", name: "Scout", orb: 3 }, client: "codex" as const, invited: 1, mcpUrl: "https://mcp.admetos.org/northwind" };
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? "GET", key: new Headers(init.headers).get("idempotency-key"), body: init.body ? JSON.parse(init.body as string) : null });
      return new Response(JSON.stringify(init.method === "POST" ? { state, ledger: [] } : state), { status: 200 });
    }) as typeof fetch;
    const c = composeClient(httpClient(fetcher), null);
    expect(await c.setup()).toEqual(state);
    await c.saveSetup(input, "intent-k1");
    expect(calls).toEqual([
      { url: "/api/setup", method: "GET", key: null, body: null },
      { url: "/api/setup", method: "POST", key: "intent-k1", body: input },
    ]);
  });

  it("the Worker's ledger claims only what Accounts turned on", () => {
    const state = { done: true, workspaceName: "Northwind", products: ["operate"], agent: { id: "agt_x1234567", name: "Scout", orb: 3 }, client: "codex" as const, invited: 1, mcpUrl: "https://mcp.admetos.org/northwind" };
    const out = toSetupResult(input, state);
    expect(out.state).toBe(state);
    expect(out.ledger.map((l) => LEDGER_LINE[l.code](l.value))).toEqual(["Named the workspace Northwind", "Turned on Operate", "Made Scout, your first agent", "Gave Codex your workspace's address", "Invited ada@example.com"]);
  });
});
