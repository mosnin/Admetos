// Setup (/welcome): what it saves, what it reports back, and how the sidebar's Get started reads it.
import { describe, expect, it } from "vitest";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { ClientError } from "../src/client/port";
import { LEDGER_LINE } from "../src/lib/onboarding/ledger";
import { installFor, PRODUCTS } from "../src/lib/onboarding/products";
import { SETUP_STEPS, stepsDone } from "../src/lib/onboarding/steps";

const input = { workspaceName: "Northwind", products: ["operate", "podium"], agent: { name: "Scout", orb: 3 }, client: "codex" as const, invites: ["ada@example.com"] };

describe("setup", () => {
  it("offers the ecosystem's products, by their registry names", () => {
    expect(PRODUCTS.map((p) => p.name)).toContain("Operate");
    expect(PRODUCTS).toHaveLength(10);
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

  it("is pending in production until Accounts serves it", async () => {
    const c = httpClient();
    await expect(c.setup()).rejects.toBeInstanceOf(ClientError);
  });
});
