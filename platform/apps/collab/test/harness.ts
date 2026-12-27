import { readFileSync, readdirSync } from "node:fs";
import { CollabServer, type FileRoomAuthority } from "@admetos/collab";
import { d1Store } from "@admetos/collab/cloudflare";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import { testD1 } from "../../events/test/d1.js";
import { collabProduct, type CollabMcpOptions } from "../src/mcp.js";

export function collabHarness(opts: Pick<CollabMcpOptions, "issuer" | "jwks"> = {}) {
  const { d1, raw } = testD1();
  const migrations = new URL("../../../packages/collab/migrations/", import.meta.url);
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
    raw.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  const store = d1Store(d1);
  const grants = new Set<string>();
  const files: FileRoomAuthority = {
    async access(p, id) {
      return grants.has([p.orgId, p.kind, p.id, id].join("/")) ? { role: "viewer", trashed: false, versionIds: [] } : null;
    },
  };
  let sequence = 0;
  const rooms = new CollabServer({ store, files, now: () => 1_700_000_000_000, newId: prefix => prefix + "_" + String(++sequence).padStart(20, "0") });
  const service = collabProduct({ db: d1, files, limiter: memoryLimiter(), ...opts });
  return { d1, raw, rooms, store, files, grants, service, app: { request: service.fetch } };
}
