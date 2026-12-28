import { expect, it } from "vitest";
import { MCP_SPEND_SCOPES, mcpAccess } from "@admetos/contracts";
import { manifest, org, person, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { parseSelection, permissionEditor } from "@admetos/accounts/src/mcp-permissions.js";
import { scopeDraft } from "@admetos/accounts/src/mcp-scope-plan.js";
import { listingFixtures } from "./mcp-fixtures.js";
import inventory from "../../integrations/mcp/inventory.json";

// Compile every actor/tool pair from the independent release inventory.
// These are Accounts ceilings. No provider grants, paid calls or tokens.
it("checks scope previews and their ordinary save forms for all eight applications and four actors", async () => {
  const env = await setup();
  const db = (await env.auth.$context).adapter;
  const store = env.auth.security.db;
  const slug = "practice";
  try {
    const { id, member, owner } = await org(env, slug);
    const admin = await person(env, "admin@practice.example");
    await env.auth.api.addMember({ body: { userId: admin.id, organizationId: id, role: "admin" } });
    const agent = "agt_least12345";
    await register(env, manifest({ id: "govern", firstParty: true, scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
    env.sqlite.prepare("insert into agentPrincipal values (?,?,?,?,'active','govern',?,?)")
      .run("test-scopes", agent, id, "Test", Date.now(), Date.now());
    for (const [appId, [source]] of await listingFixtures()) {
      await register(env, source);
      await installFirstPartyApp(env.auth, env.config, { org: slug, appId }, { headers: env.operator });
    }
    for (const [role, actor] of [["member", member], ["owner", owner], ["admin", admin], ["agent", owner]] as const) {
      const target = role === "agent" ? "agent:" + agent : "me";
      const editor = await permissionEditor(db, store, actor.id, slug, target);
      if (!editor) throw Error("Missing test editor " + role);
      const visible = inventory.tools.filter(t => t.audiences.includes(role));
      expect(editor.apps.flatMap(a => a.tools.map(t => a.id + "_" + t.name)).sort())
        .toEqual(visible.map(t => t.name).sort());
      const page = new URLSearchParams({ org: slug, target, revision: "0", preset: "custom", intent: "minimum" });
      for (const app of editor.apps) page.set("binding." + app.id, app.binding);
      for (const tool of inventory.tools) {
        page.set("tool", tool.name);
        const draft = scopeDraft(editor, page);
        if (!tool.audiences.includes(role)) {
          expect(draft).toBeUndefined();
          continue;
        }
        if (!draft) throw Error("Missing required scope plan " + tool.name);
        const app = editor.apps.find(a => a.id === tool.id)!;
        expect(draft.pages).toHaveLength(1);
        expect(draft.pages[0]!.reasons.filter(r => r.pending).map(r => r.scope).sort()).toEqual(
          tool.scopes.filter(s => MCP_SPEND_SCOPES.includes(s)).sort());
        const proposal = parseSelection(editor, draft.form);
        if (proposal?.mode !== "custom") throw Error("Invalid required scope preview");
        expect(proposal.graph).toBe(false);
        expect(proposal.apps).toHaveLength(1);
        expect([...proposal.apps[0]!.scopes].sort()).toEqual([...tool.scopes].sort());
        const permitted = await app.project(mcpAccess([proposal]));
        expect(permitted?.tools.map(t => app.id + "_" + t.name)).toEqual([tool.name]);
        const save = new URLSearchParams(draft.form);
        save.set("intent", "save");
        expect(parseSelection(editor, save)).toEqual(proposal);
        for (const field of draft.form.getAll("scope")) {
          const omitted = new URLSearchParams(save);
          omitted.delete("scope", field);
          expect(parseSelection(editor, omitted)).toBeUndefined();
        }
      }
      // Verify the union remains app-specific when permission names overlap.
      page.delete("tool");
      for (const t of visible) page.append("tool", t.name);
      const all = scopeDraft(editor, page)!;
      const selection = parseSelection(editor, all.form);
      if (selection?.mode !== "custom") throw Error("Expected combined selection");
      for (const app of selection.apps) {
        const subset = visible.filter(t => t.id === app.app);
        expect([...app.scopes].sort()).toEqual([...new Set(subset.flatMap(t => t.scopes))].sort());
        expect(app.tools.map(t => app.app + "_" + t).sort()).toEqual(subset.map(t => t.name).sort());
      }
    }
    expect(env.sqlite.prepare("select count(*) as n from mcpBoundary").get()).toMatchObject({ n: 0 });
  } finally {
    env.sqlite.close();
  }
}, 30_000);
