// Run on the product server. Supply a bounded primary pool using only
// the reader role. Keep credentials, query values and results out of logs.
export const queries = Object.freeze({
  link: "select * from admetos_read.identify($1,$2,$3,$4,$5,$6)",
  allow: "select * from admetos_read.admit($1,$2,$3,$4,$5,$6,$7,$8)",
  project: "select * from admetos_read.project($1::uuid,$2,$3,$4,$5::bigint,$6)",
});

function grant(row) {
  if (!row || row.kind !== "person" || typeof row.membership_version !== "string" ||
      !/^[1-9][0-9]{0,15}$/u.test(row.membership_version)) return null;
  const membershipVersion = Number(row.membership_version);
  if (!Number.isSafeInteger(membershipVersion)) return null;
  return {
    issuer: row.issuer, appId: row.app, orgId: row.workspace, kind: row.kind, subject: row.subject,
    clientId: row.client_id, workspaceId: row.workspace_id, actorId: row.actor_id,
    grantId: row.grant_id, revision: row.revision, active: row.active, role: row.role,
    membershipVersion, tools: [row.tool],
  };
}

export function recordStore(primary, { issuer, appId, tool }) {
  if (typeof primary !== "function") throw Error("Supply the product reader");
  const accepts = k => k.kind === "person" && k.issuer === issuer && k.appId === appId;
  const identity = k => [k.issuer, k.appId, k.orgId, k.kind, k.subject, k.clientId];
  async function one(text, values, signal) {
    signal.throwIfAborted();
    const rows = await primary(text, values, signal);
    signal.throwIfAborted();
    return Array.isArray(rows) && rows.length === 1 && rows[0]?.tool === tool ? rows[0] : null;
  }
  return Object.freeze({
    async lookup(key, signal) {
      if (!accepts(key)) return null;
      return grant(await one(queries.link, identity(key), signal));
    },
    async lookupRecord(key, signal, target) {
      if (!accepts(key) || target.tool !== tool) return null;
      const row = await one(queries.allow, [...identity(key), target.tool, target.recordId], signal);
      const link = grant(row);
      if (!link || row.object_id !== target.recordId) return null;
      return { grant: link, tool: row.tool, recordId: row.object_id,
        minimumRole: row.minimum_role, granted: row.granted };
    },
    async project(c, recordId) {
      if (c.kind !== "person" || c.tool !== tool) return null;
      const row = await one(queries.project,
        [c.grantId, c.workspaceId, c.actorId, c.tool, c.revision, recordId], c.signal);
      if (!row || row.object_id !== recordId) return null;
      return {
        source: { workspaceId: row.workspace_id, actorId: row.actor_id, grantId: row.grant_id,
          revision: row.revision, tool: row.tool, recordId: row.object_id,
          minimumRole: row.minimum_role, granted: row.granted },
        value: row.document,
      };
    },
  });
}
