import { z } from "zod";
import { createMcpProduct, defineMcpCatalog, defineMcpTool, type McpContext, type McpProductOptions, type McpRequestOptions } from "@admetos/sdk/mcp";

/** An app owns these operations. Always use context.principal.org.id. Check
 * live object ACLs inside the domain transaction. Forward context.operation
 * to any provider that supports idempotency. */
export interface Notes {
  get(context: McpContext, id: string): Promise<{ id: string; title: string }>;
  rename(context: McpContext, id: string, title: string): Promise<{ id: string; title: string }>;
}

const id = z.string().regex(/^[a-z0-9-]{1,64}$/);
const title = z.string().min(1).max(120);
const output = z.strictObject({ id, title });

/** One definition generates the manifest, listing and HTTP service. */
export function notesCatalog(appId: string, url: string, notes: Notes) {
  return defineMcpCatalog(appId, url, [
    defineMcpTool({
      policy: {
        name: "get_note", effect: "read", output: "untrusted",
        access: { scopes: ["context:read"], principals: ["agent", "person"] },
      },
      description: "Read the title of one note visible to you in this workspace.",
      input: z.strictObject({ id }), output,
      execute: (context, input) => notes.get(context, input.id),
    }),
    defineMcpTool({
      policy: {
        name: "rename_note", effect: "write", compensation: "manual", output: "untrusted",
        access: { scopes: ["context:write"], principals: ["agent", "person"] },
      },
      description: "Rename one note. Use one idempotency key per intended rename.",
      input: z.strictObject({ id, title, idempotencyKey: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/) }),
      output,
      execute: (context, input) => notes.rename(context, input.id, input.title),
    }),
  ]);
}

export function notesServer(appId: string, url: string, notes: Notes, options: Omit<McpProductOptions, "catalog"> | Omit<McpRequestOptions, "catalog">) {
  const catalog = notesCatalog(appId, url, notes);
  return { catalog, handler: createMcpProduct({ ...options, catalog }) };
}
