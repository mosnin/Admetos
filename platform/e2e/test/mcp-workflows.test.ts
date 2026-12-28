import { readFile, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import {
  isMcpRead, McpReadWorkflow, McpWorkflowSource, mcpDigest, mcpReadGroups, mcpReadProjection,
  mcpReadRow, splitFederatedToolName, toolOutput,
} from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import discovery from "../../integrations/mcp/discovery.lock.json";
import catalog from "../../integrations/mcp/inventory.json";
import source from "../../integrations/mcp/workflows.json";
import policy from "../../apps/mcp/definitions.json";
import { practiceGateway, type Role } from "../../integrations/mcp/practice/gateway.js";
import { practiceData } from "./mcp-practice-data.js";

const server = "https://gateway.practice.invalid/practice";
const roles: Role[] = ["admin", "agent", "member", "owner"];
const host = () => ({ token: "synthetic", signal: AbortSignal.timeout(5000) });

// Build from the signed listings and real gateway projection. Verify every
// read as each caller before writing anything. No user, account or service.
it("binds each comparison to the reviewed apps, exact scopes and live read projections for every role", async () => {
  const fixture = await practiceData(policy, discovery);
  const clients = new Map<Role, ReturnType<typeof createGatewayClient>>();
  let observations = 0;
  for (const role of roles) {
    const gateway = await practiceGateway(fixture, { role, tools: [], reads: true });
    clients.set(role, createGatewayClient({
      url: server, client: { name: "workflow", version: "1" },
      fetch: async (url, init) => {
        expect(url).toBe(server);
        const frame = JSON.parse(String(init?.body));
        expect(frame).toMatchObject({ method: "tools/call", params: { name: "admetos_search" } });
        expect(Object.keys(frame.params.arguments)).toEqual(["reads"]);
        observations++;
        return gateway.request(init!);
      },
    }));
  }
  const compiled: McpReadWorkflow[] = [];
  for (const item of McpWorkflowSource.parse(source).workflows) {
    const names = item.steps.map(t => t.name);
    const tools = names.map(name => catalog.tools.find(t => t.name === name)!);
    const audiences = roles.filter(r => tools.every(t => t.audiences.includes(r)));
    if (!audiences.length) throw Error("No common principal for " + item.id);
    const result = await clients.get(audiences[0]!)!.checkReads({ ...host(), names });
    expect(result.complete, item.id).toBe(true);
    const steps = await Promise.all(item.steps.map(async (step, i) => {
      const { appId, tool } = splitFederatedToolName(step.name)!;
      const product = fixture.products.find(p => p.product.id === appId)!.product;
      const declaration = product.tools!.find(t => t.name === tool)!;
      const entry = fixture.policy.products.find(p => p.app === appId)!.tools.find(t => t.name === tool)!;
      const providerInput = entry.providerInput === true;
      const listing = discovery.products.find(p => p.app === appId)!;
      const definition = (listing.definitions as Partial<Record<string, string>>)[tool]!;
      if (!isMcpRead(declaration) || !declaration.access) throw Error("Unsafe workflow step " + step.name);
      const scopes = [...declaration.access.scopes].sort();
      const audiences = roles.filter(r => tools[i]!.audiences.includes(r));
      const output = toolOutput(declaration);
      const areas = (declaration.areas ?? []).filter(a => a !== "secrets").sort();
      const row = result.reads[i]!;
      if (row.state !== "listed") throw Error("Missing read " + step.name);
      const { details } = row;
      const { principals, personRoles } = details;
      expect(roles.filter(r => r === "agent" ? principals?.includes("agent") :
        principals?.includes("person") && (!personRoles || personRoles.includes(r)))).toEqual(audiences);
      expect([...details.requiredScopes!].sort()).toEqual(scopes);
      expect([...details.areas].sort()).toEqual(areas);
      expect(details.output).toBe(output);
      expect(tools[i]).toMatchObject({ id: appId, output, effect: "read" });
      expect([...tools[i]!.scopes].sort()).toEqual(scopes);
      expect(!!mcpReadRow(appId, declaration, audiences[0] === "agent" ? "agent" : "person")).toBe(tools[i]!.readList);
      const wire = fixture.products.find(p => p.product.id === appId)!.listing.find(t => t.name === tool);
      expect(await mcpDigest(wire)).toBe(definition);
      if (!providerInput) expect(definition).toBe(entry.digest);
      const projection = await mcpReadProjection(row.name, details, providerInput);
      return { ...step, projection, providerInput, scopes, audiences, output, areas };
    }));
    const products = mcpReadGroups({ principal: audiences[0] === "agent" ? "agent" : "person", rows: steps }).map(({ app, scopes }) => ({
      app, scopes, release: fixture.products.find(p => p.product.id === app)!.release,
      guide: discovery.products.find(p => p.app === app)!.guide.reviewId,
    }));
    const fields = {
      format: "admetos.read-workflow/v1", ...item, steps, products, audiences, readList: tools.every(t => t.readList),
    };
    const reviewId = await mcpDigest(fields);
    const workflow = McpReadWorkflow.parse({ ...fields, reviewId });
    for (const [role, client] of clients) {
      const check = await client.checkWorkflow({ ...host(), workflow, approved: { server, reviewId } });
      expect(check.reads.map(r => r.name)).toEqual(names);
      expect(check.reads.map(r => r.state), item.id + "/" + role).toEqual(steps.map(t =>
        !t.audiences.includes(role) ? "unavailable" : t.providerInput ? "review_input" : "matches"));
      expect(check.state).toBe(!audiences.includes(role) ? "blocked" :
        steps.some(t => t.providerInput) ? "review_input" : "matches");
    }
    compiled.push(workflow);
  }
  expect(observations).toBe(compiled.length * (1 + roles.length));
  const used = new Set(compiled.flatMap(w => w.products.map(p => p.app)));
  expect([...used].sort()).toEqual(fixture.products.map(p => p.product.id).sort());
  const file = new URL("../../integrations/mcp/workflows.lock.json", import.meta.url);
  const text = JSON.stringify(compiled, null, 2) + "\n";
  if (process.env.MCP_WORKFLOW_UPDATE === "1") await writeFile(file, text);
  expect(await readFile(file, "utf8"), "Run pnpm mcp:workflows and review every difference").toBe(text);
}, 30_000);
