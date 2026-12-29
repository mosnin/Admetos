import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { admitsTool, AppManifest, MemberRole, McpDefinitionPolicy, mcpDeploymentRoutes, MCP_REVIEWED_ROUTES, toolOutput } from "@admetos/contracts";
import { connectionsManifest } from "../../../apps/connections/src/manifest.js";
import { messagingManifest } from "../../../apps/messaging/src/manifest.js";
import { compileGuide, GUIDE_REFERENCE, guideColumns, guideTool } from "../src/mcp-guide.js";
import { reviewMcpProduct } from "../src/mcp-review.js";

const apps = new URL("../../../apps/", import.meta.url);
const catalog = new URL("../../../integrations/mcp/inventory.json", import.meta.url);
const doc = new URL("../../../docs/specs/mcp-products.md", import.meta.url);
const read = (file: URL) => readFileSync(file, "utf8");
const generated: Record<string, (base: string) => unknown> = { connections: connectionsManifest, messaging: messagingManifest };
const code = (s: string) => "`" + s + "`";

/** Keep this inventory downstream of the product definitions. Neither a
 * hand-maintained list nor this test makes a product routable. */
it("pairs every local MCP product with its reviewed service route and current permission inventory", async () => {
  const config = read(new URL("mcp/wrangler.toml", apps));
  expect(config).toContain(`MCP_ROUTES = "${MCP_REVIEWED_ROUTES}"`);
  const policy = McpDefinitionPolicy.parse(JSON.parse(read(new URL("mcp/definitions.json", apps))));
  const routes = mcpDeploymentRoutes(policy);
  const services = new Map([...config.matchAll(/\[\[services\]\]\s+binding = "([^"]+)"\s+service = "([^"]+)"/g)].map(m => [m[1]!, m[2]!]));
  const manifests: AppManifest[] = [];
  for (const entry of readdirSync(apps, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    const file = ["admetos.app.json", "admetos-app.json"].map(name => new URL(id + "/" + name, apps)).find(existsSync);
    const build = generated[id];
    if (!file && !build) continue;
    const manifest = AppManifest.parse(file ? JSON.parse(read(file)) : build!("https://" + id + ".admetos.org"));
    if (!manifest.mcp) continue;
    expect(manifest.id).toBe(id);
    manifests.push(manifest);
  }
  expect(manifests.length).toBeGreaterThan(0);
  expect(manifests.map(m => m.id).sort()).toEqual(routes.filter(r => "binding" in r).map(r => r.app).sort());
  const rows: string[] = [];
  const detail: string[] = [];
  const inventory: string[] = [];
  const audiences = [...MemberRole.options, "agent" as const];
  let total = 0;
  for (const m of manifests.sort((a, b) => a.id < b.id ? -1 : 1)) {
    const report = await reviewMcpProduct(m);
    if (!report.ok) throw new Error(m.id + " · " + report.problems.join(", "));
    expect(routes.filter(r => r.app === m.id)).toEqual([report.route]);
    const service = services.get(report.route.binding);
    const name = /^name = "([^"]+)"/m.exec(read(new URL(m.id + "/wrangler.toml", apps)))?.[1];
    expect(service, report.route.binding).toBeTruthy();
    expect(service, report.route.binding).toBe(name);
    const tools = m.mcp!.tools;
    total += tools.length;
    const counts = ["read", "write", "destructive", "external"].map(effect => tools.filter(t => t.effect === effect).length);
    rows.push(`| [${m.name}](#${m.id}) | ${code(service!)} | ${counts.join(" | ")} | ${tools.length} |`);
    detail.push("", "## " + m.name, "", code(report.route.binding) + " → " + code(m.mcp!.url), "",
      ...guideColumns());
    for (const t of [...tools].sort((a, b) => a.name < b.name ? -1 : 1)) {
      const { notes, selectable, row } = guideTool(m.id, t);
      // Compile the same admission predicate used by Accounts. Renderers
      // must not infer a role, principal or scope from documentation text.
      const eligible = audiences.filter(actor =>
        admitsTool(t, t.access!.scopes, actor === "agent" ? "agent" : "person", actor === "agent" ? undefined : actor));
      expect(eligible.length).toBeGreaterThan(0);
      inventory.push(JSON.stringify({
        id: m.id, app: m.name, name: m.id + "_" + t.name, effect: t.effect, scopes: t.access!.scopes,
        audiences: eligible, output: toolOutput(t), readList: selectable, extra: notes.join(", "),
      }));
      detail.push(row);
    }
    // Only reviewed local products have published instructions. The
    // appendix comes from the actual declarations above, never a remote
    // tools/list, description, schema, input, result or account record.
    const guide = new URL("../../../integrations/mcp/products/admetos-app-" + m.id + "/SKILL.md", import.meta.url);
    if (existsSync(guide)) {
      const info = lstatSync(guide);
      if (!lstatSync(new URL("../", guide)).isDirectory() || !lstatSync(new URL(".", guide)).isDirectory() ||
          !info.isFile() || info.nlink !== 1 || info.size > 16 * 1024) throw Error("Check local product guide for " + m.id);
      const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(guide));
      const parts = content.split(GUIDE_REFERENCE);
      expect(parts, m.id).toHaveLength(2);
      const { text: expected } = compileGuide(m, parts[0]!);
      if (process.env.MCP_INVENTORY_UPDATE === "1" && expected !== content) writeFileSync(guide, expected);
      expect(read(guide)).toBe(expected);
    }
  }
  const markdown = [
    "# MCP product inventory", "",
    `The ${manifests.length} product manifests in this checkout declare **${total} tools**. The gateway adds twelve core tools. Individual connections see only eligible tools. Installation, user and agent grants, live product state, record permissions and policy can narrow this list further.`,
    "",
    "**Read list** marks tools eligible for a [portable read request](mcp-permissions.md#prepare-a-read-list). Accounts verifies the target connection and current declaration before preview. Other tools require manual selection.", "",
    "Run " + code("pnpm mcp:verify:invocations") + " for [local invocation checks](../testing/mcp-evidence.md#application-calls-by-role). They exercise role exclusions, policy refusals and allowed reads against seeded products. Change and credential tests stop before execution.", "",
    "Regenerate with " + code("pnpm mcp:inventory") + " from " + code("platform") + ". The test compares each configured service with the product Worker and reviews each manifest. This table describes source configuration. [Release checks](../runbooks/mcp.md) establish deployment readiness.",
    "",
    "| App | Worker | Read | Write | Destructive | External | Total |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ...rows, ...detail, "",
  ].join("\n");
  const data = '{\n  "format": "admetos.mcp-inventory/v1",\n  "tools": [\n    ' + inventory.join(",\n    ") + "\n  ]\n}\n";
  if (process.env.MCP_INVENTORY_UPDATE === "1") {
    writeFileSync(doc, markdown);
    writeFileSync(catalog, data);
  }
  expect(read(catalog)).toBe(data);
  expect(read(doc)).toBe(markdown);
});
