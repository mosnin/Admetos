import { z } from "zod";
import { federatedToolName, nativeMcpName } from "@admetos/contracts";
import { createMcpProduct, defineMcpCatalog, defineMcpTool, type McpProductOptions } from "@admetos/sdk/mcp";

// Synthetic load shapes only. Never import manifests or executable
// capabilities from release inputs to run this benchmark.
export const dimensions = z.array(z.tuple([z.number().int().min(1).max(500), z.number().int().min(0).max(500)]))
  .min(1).max(64).refine(rows => rows.every(([n, dotted]) => dotted <= n) &&
    rows.reduce((n, [size]) => n + size, 0) <= 10_000);
export type Dimensions = z.infer<typeof dimensions>;
type Identity = Pick<McpProductOptions, "issuer" | "jwks"> & { org: string; agent: string };
const input = z.strictObject({ index: z.number().int().min(0).max(499) });
const output = z.strictObject({ app: z.string().max(16), index: z.number().int().min(0).max(499) });
const number = (index: number) => String(index).padStart(3, "0");
export const marker = "shaperehearsal";

export function syntheticCatalogs(rows: Dimensions, identity: Identity) {
  const traffic = { listing: 0, checks: 0, calls: 0, reads: 0, unavailable: new Set<string>() };
  const expected: { id: string; name: string; native: string; index: number }[] = [];
  const products = dimensions.parse(rows).map(([size, dotted], i) => {
    const appId = "zload" + number(i);
    const url = "https://" + appId + ".example.org/mcp";
    const tools = Array.from({ length: size }, (_, index) => {
      const name = "inspect" + (index < dotted ? "." : "_") + number(index);
      const canonical = federatedToolName(appId, name);
      expected.push({ id: appId, name: canonical, native: nativeMcpName(appId, name)!, index });
      return defineMcpTool({
        policy: {
          name, effect: "read", output: "untrusted",
          access: { scopes: ["context:read"], principals: ["agent"] },
        },
        description: "Inspect the synthetic " + marker + " record at the requested index.",
        input, output,
        async execute({ principal }, args) {
          if (principal.org.id !== identity.org || principal.id !== identity.agent || args.index !== index ||
              traffic.unavailable.has(canonical)) throw Error("Out of scope");
          traffic.reads++;
          return { app: appId, index };
        },
      });
    });
    const catalog = defineMcpCatalog(appId, url, tools);
    const handler = createMcpProduct({
      issuer: identity.issuer, jwks: identity.jwks, version: "1.0.0", catalog,
      async loadAuthorization(p, request) {
        if (p.kind !== "agent" || p.id !== identity.agent || p.org.id !== identity.org) return null;
        if (request.purpose === "list") traffic.listing++;
        else if (request.purpose === "call") traffic.calls++;
        else throw Error("Unexpected request");
        return action => {
          if (action.purpose === "list") traffic.checks++;
          return !traffic.unavailable.has(federatedToolName(appId, action.tool.name));
        };
      },
    });
    return { catalog, handler };
  });
  return { products, expected, traffic };
}
