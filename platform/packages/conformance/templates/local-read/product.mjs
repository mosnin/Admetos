import { z } from "zod";
import { createMcpReadAdapter, defineMcpLocalRead } from "@admetos/sdk/mcp-local";
import { bindMcpReadCatalog, sqliteMcpReadRedemptions } from "@admetos/sdk/mcp";
import manifest from "./admetos.app.json" with { type: "json" };

// No dynamic SQL identifiers. These queries take the same immutable
// authorization inputs. A record denial never needs to load the title.
const visible = `
  FROM local_links AS l
  JOIN record_access AS a
    ON a.grant_id = l.grant_id AND a.workspace_id = l.workspace_id
  JOIN records AS r
    ON r.workspace_id = a.workspace_id AND r.record_id = a.record_id
  WHERE l.grant_id = ? AND l.workspace_id = ? AND l.actor_id = ?
    AND CAST(l.revision AS TEXT) = ? AND l.kind = ?
    AND l.active = 1 AND l.get_record = 1 AND a.record_id = ?
    AND ? = 'get_record'
    AND CASE ?
      WHEN 'owner' THEN l.role = 'owner'
      WHEN 'admin' THEN l.role IN ('admin','owner')
      WHEN 'member' THEN l.kind = 'person'
      WHEN 'agent' THEN l.kind = 'agent'
      ELSE 0 END
    AND (a.admin_only = 0 OR ? IN ('admin','owner'))`;

function parameters(ctx, input) {
  ctx.signal.throwIfAborted();
  return [ctx.grantId, ctx.workspaceId, ctx.actorId, ctx.revision, ctx.kind, input.id, ctx.tool, ctx.role, ctx.role];
}

/** Supply a read-only connection to the product's own storage. Statement
 * handles are shared. Decisions, grants and results are per request. */
export function localStore(db) {
  if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1 ||
      db.prepare("PRAGMA recursive_triggers").get()?.recursive_triggers !== 1) {
    throw Error("Enable foreign keys and recursive triggers on every connection");
  }
  const link = db.prepare(`
    SELECT issuer,app_id AS appId,org_id AS orgId,kind,subject,client_id AS clientId,
           workspace_id AS workspaceId,actor_id AS actorId,grant_id AS grantId,
           CAST(revision AS TEXT) AS revision,role,membership_version AS membershipVersion
      FROM local_links
     WHERE issuer = ? AND app_id = ? AND org_id = ?
       AND kind = ? AND subject = ? AND client_id = ?
       AND active = 1 AND get_record = 1`);
  const hasAccess = db.prepare("SELECT 1" + visible);
  const read = db.prepare(`
    SELECT l.grant_id AS grantId, CAST(l.revision AS TEXT) AS revision,
           l.actor_id AS actorId, l.workspace_id AS workspaceId, r.title` + visible);
  return {
    async lookup(key, signal) {
      signal.throwIfAborted();
      const match = link.get(key.issuer, key.appId, key.orgId, key.kind, key.subject, key.clientId);
      if (!match) return null;
      const { membershipVersion, ...ids } = match;
      return { ...ids, ...(ids.kind === "person" ? { membershipVersion } : {}), active: true, tools: ["get_record"] };
    },
    authorize(ctx, input) {
      return !!hasAccess.get(...parameters(ctx, input));
    },
    async query(ctx, input) {
      // Recheck the exact grant, revision, role and object in the same
      // SQLite snapshot as the value. Source fields come from the join.
      const result = read.get(...parameters(ctx, input));
      if (!result) return null;
      const { title, ...ids } = result;
      return { source: { ...ids, tool: "get_record", granted: true }, value: { title } };
    },
  };
}

function adapterFor({ authorize, query }) {
  const read = defineMcpLocalRead({
    name: "get_record", description: "Read a visible record title in the current workspace.",
    input: z.strictObject({ id: z.string().min(1).max(80) }),
    output: z.strictObject({ title: z.string().min(1).max(200) }),
    authorize, query,
  });
  return createMcpReadAdapter({ appId: manifest.id, url: manifest.mcp.url, reads: [read] });
}

export function definitions() {
  const adapter = adapterFor({ authorize: () => false, query: async () => null });
  const catalog = bindMcpReadCatalog(manifest, adapter.bindings);
  return { manifest, listing: { tools: catalog.tools.map(t => t.wire) } };
}

// For signed isolation checks in a disposable database.
export function subject(store) {
  return adapterFor(store).connect({ manifest, lookup: store.lookup });
}

// Pin the issuer in product configuration. Only the local test passes
// synthetic verification keys. Never accept keys or issuer from a caller.
export function service({ db, issuer, jwks, ticketDb }) {
  const store = localStore(db);
  const redemptions = ticketDb ? sqliteMcpReadRedemptions(ticketDb) : undefined;
  return adapterFor(store).open({ manifest, lookup: store.lookup, issuer, jwks, version: "1.0.0", redemptions });
}
