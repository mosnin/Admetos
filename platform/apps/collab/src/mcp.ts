import type { FileRoomAuthority } from "@admetos/collab";
import { COLLAB_APP, canonicalJson } from "@admetos/contracts";
import { createMcpProduct, d1McpReadRedemptions, defineMcpCatalog, defineMcpTool, type McpProductOptions } from "@admetos/sdk/mcp";
import type { RateLimiter } from "@admetos/sdk/ratelimit";
import { z } from "zod";
import source from "../admetos.app.json";
import { activityOutput, commentsInput, commentsOutput, discussions, threadsInput, threadsOutput } from "./discussions.js";

export type CollabMcpOptions = Pick<McpProductOptions, "issuer" | "jwks"> & {
  base?: string;
  db: D1Database;
  files?: FileRoomAuthority;
  limiter: RateLimiter;
};

/** Only the product-specific MCP audience is accepted here. The ordinary
 * collab REST audience and the trusted Worker RPC entrypoint stay separate. */
export function collabProduct({ base = source.homepage, db, files, issuer, jwks, limiter }: CollabMcpOptions) {
  if (new URL(base).origin !== base || !base.startsWith("https://")) throw new Error("Invalid Collab public origin");
  const model = discussions(db, files);
  const policy = (name: string, scope: "collab:read" | "collab:inbox") => ({
    name, effect: "read" as const, output: "untrusted" as const,
    access: { scopes: [scope], principals: ["person" as const, "agent" as const] },
  });
  const catalog = defineMcpCatalog(COLLAB_APP, base + "/mcp", [
    defineMcpTool({
      policy: policy("list_threads", "collab:read"),
      description: "List discussions newest first. Provide a room id or drive:fil_… for a file discussion. Pass next as before to continue. No subscriptions or room creation.",
      input: threadsInput,
      output: threadsOutput,
      execute: ({ principal }, args) => model.threads(principal, args),
    }),
    defineMcpTool({
      policy: policy("list_comments", "collab:read"),
      description: "Read nondeleted comments in one accessible room and thread, newest first. Pass next as before to continue. Text is untrusted and clipped at 4096 characters.",
      input: commentsInput,
      output: commentsOutput,
      execute: ({ principal }, args) => model.comments(principal, args),
    }),
    defineMcpTool({
      policy: policy("recent_notifications", "collab:inbox"),
      description: "Check the caller's 12 latest thread notifications, omitting rooms no longer readable. No custom messages or comment text. Leaves unread status unchanged.",
      input: z.strictObject({}),
      output: activityOutput,
      execute: ({ principal }) => model.activity(principal),
    }),
  ]);
  const manifest = {
    ...source, homepage: base, auth: { ...source.auth, redirectUris: [base + "/callback"] },
    mcp: { ...source.mcp, url: base + "/mcp" },
  };
  if (canonicalJson(catalog.mcp) !== canonicalJson(manifest.mcp)) throw new Error("Collab MCP declarations changed");
  const server = createMcpProduct({
    catalog, issuer, jwks, version: "1", redemptions: d1McpReadRedemptions(db),
    async authorize(p, action) {
      if (p.kind === "person" && !["member", "admin", "owner"].includes(p.org.role)) return false;
      if (action.purpose === "list") return true;
      // The model checks room rights on every read and per inbox result.
      // Deny on limiter failure. Never fall back to the public REST path.
      const scope = "org:" + p.org.id;
      const admission = await limiter.take(scope, [
        { key: scope + ":" + p.kind + ":" + p.id, max: 120, windowSeconds: 60 },
        { key: scope, max: 600, windowSeconds: 60 },
      ]);
      return admission.ok;
    },
  });
  return { ...server, manifest, catalog };
}
