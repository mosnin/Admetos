import { d1McpReadRedemptions } from "@admetos/sdk/mcp";
import { recordStore, openRecord } from "./records.mjs";
export { definitions, subject } from "./records.mjs";

// Start every authorization query on the primary. A session that already
// ran a query could serve a later read from a replica. Never retain one.
export function localStore(db) {
  const prepare = sql => (...args) => db.withSession("first-primary").prepare(sql).bind(...args).first();
  const ordinary = recordStore(prepare);
  const find = prepare(`
    SELECT l.issuer, l.app_id AS appId, l.org_id AS orgId, l.kind, l.subject, l.client_id AS clientId,
           l.workspace_id AS workspaceId, l.actor_id AS actorId, l.grant_id AS grantId,
           CAST(l.revision AS TEXT) AS revision, l.role, l.membership_version AS membershipVersion,
           a.record_id AS recordId, a.admin_only AS adminOnly
      FROM local_links AS l
      JOIN record_access AS a ON a.grant_id=l.grant_id AND a.workspace_id=l.workspace_id
      JOIN records AS r ON r.workspace_id=a.workspace_id AND r.record_id=a.record_id
     WHERE l.issuer=? AND l.app_id=? AND l.org_id=? AND l.kind=? AND l.subject=? AND l.client_id=?
       AND l.active=1 AND l.get_record=1 AND a.record_id=?`);
  // Each validated object belongs to one call. Keep no principal, arguments
  // or ACL after consumption. The final database read repeats the policy.
  const checks = new WeakMap();
  return {
    includeReadTarget: true,
    async lookup(key, signal, target) {
      if (!target) return ordinary.lookup(key, signal);
      signal.throwIfAborted();
      if (key.kind !== "person" || target.tool !== "get_record") return null;
      const args = target.arguments;
      const row = await find(key.issuer, key.appId, key.orgId, key.kind, key.subject, key.clientId, args.id);
      if (!row) return null;
      const { recordId, adminOnly, ...grant } = row;
      if (recordId !== args.id || (adminOnly !== 0 && adminOnly !== 1)) return null;
      const { actorId, grantId, workspaceId, revision } = grant;
      checks.set(args, { signal, actorId, grantId, workspaceId, revision, role: grant.role, adminOnly });
      return { ...grant, tools: ["get_record"], active: true };
    },
    authorize(ctx, args) {
      const check = checks.get(args);
      checks.delete(args);
      ctx.signal.throwIfAborted();
      const role = ctx.role === "member" ||
        (ctx.role === "admin" && (check?.role === "owner" || check?.role === "admin")) ||
        (ctx.role === "owner" && check?.role === "owner");
      return !!check && role && ctx.kind === "person" && ctx.tool === "get_record" && ctx.signal === check.signal &&
        ctx.actorId === check.actorId && ctx.grantId === check.grantId && ctx.workspaceId === check.workspaceId &&
        ctx.revision === check.revision && (check.adminOnly === 0 || ctx.role === "admin" || ctx.role === "owner");
    },
    query: ordinary.query,
  };
}

export function service({ db, issuer, jwks }) {
  return openRecord(localStore(db), { issuer, jwks, redemptions: d1McpReadRedemptions(db) });
}
