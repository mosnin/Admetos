import type { McpCatalog } from "@admetos/sdk/mcp";
import type { JSONWebKeySet } from "jose";

export declare function startWorkerExample(root: string, issuer: string, publicKeys: JSONWebKeySet, comparison?: true): Promise<{
  db: D1Database;
  reference?: D1Database;
  catalog: Omit<McpCatalog, "tools"> & { tools: readonly Pick<McpCatalog["tools"][number], "wire">[] };
  keyRequests: number[];
  rejected(): number;
  close(): Promise<void>;
  send(instance: 0 | 1 | 2, req: Request): Promise<Response>;
}>;
