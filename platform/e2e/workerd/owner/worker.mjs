// Trusted synthetic Worker, built before the owner snapshots exist. The
// release compiler has no route for evaluating a supplied implementation.
import { z } from "zod";
import { issuerKeys } from "@admetos/sdk/auth";
import { createMcpReadAdapter, defineMcpLocalRead } from "@admetos/sdk/mcp-local";
import { d1McpReadRedemptions } from "@admetos/sdk/mcp";
import { readJson } from "@admetos/sdk/mcp-wire";
import manifest from "./manifest.json" with { type: "json" };

const issuer = "https://accounts.admetos.invalid";
const keys = issuerKeys(issuer, {
  async fetch(input, init) {
    const url = issuer + "/.well-known/jwks.json";
    if (String(input) !== url || (init?.method ?? "GET") !== "GET") throw Error();
    const signal = AbortSignal.timeout(5000);
    const response = await fetch(url, { redirect: "error", signal });
    if (!response.ok) throw Error();
    return Response.json(await readJson(response, 65536, signal));
  },
});
const platforms = new WeakMap();
const match = ` from identities i
  join access a on a.workspace = i.workspace and a.grant_id = i.grant_id
  join documents d on d.workspace = a.workspace and d.operation = a.operation and d.ref = a.ref
 where i.active = 1 and a.operation = ? and a.ref = ?`;
const row = `i.workspace as workspaceId, i.actor as actorId, i.grant_id as grantId, i.rev as revision`;

function open(db) {
  const query = (sql, ...args) => db.withSession("first-primary").prepare(sql).bind(...args).first();
  const each = new WeakMap();
  async function lookup(key, signal, target) {
    signal.throwIfAborted();
    if (key.kind !== "person") return null;
    if (!target) {
      // A listing has no record argument. Return only operations with
      // an actual grant for this principal in this workspace.
      const { results } = await db.withSession("first-primary").prepare(
        "select distinct " + row + ", i.role, i.membership as membershipVersion, a.operation" +
        " from identities i join access a on a.workspace=i.workspace and a.grant_id=i.grant_id" +
        " where i.active=1 and i.issuer=? and i.app=? and i.org=? and i.subject=? and i.client=? limit 3",
      ).bind(key.issuer, key.appId, key.orgId, key.subject, key.clientId).all();
      if (!results.length || results.length > manifest.mcp.tools.length) return null;
      const { operation, ...identity } = results[0];
      return { ...identity, ...key, active: true, tools: results.map(r => r.operation) };
    }
    const grant = await query(`select ${row}, i.role, i.membership as membershipVersion` + match +
      " and i.issuer = ? and i.app = ? and i.org = ? and i.subject = ? and i.client = ?",
      target.tool, target.arguments.ref, key.issuer, key.appId, key.orgId, key.subject, key.clientId);
    if (!grant) return null;
    each.set(target.arguments, { ...grant, tool: target.tool });
    return { ...grant, ...key, active: true, tools: [target.tool] };
  }
  const reads = manifest.mcp.tools.map(({ name }) => defineMcpLocalRead({
    name, description: "Read " + name.replace("_", " ") + " by reference.",
    input: z.strictObject({ ref: z.string().min(1).max(80) }),
    output: z.strictObject({ label: z.string().min(1).max(80) }),
    async authorize(context, args) {
      const verified = each.get(args);
      each.delete(args);
      return !!verified && ["tool", "grantId", "revision", "actorId", "workspaceId", "role"]
        .every(k => verified[k] === context[k]);
    },
    async query(context, args) {
      context.signal.throwIfAborted();
      const found = await query(`select ${row}, d.label` + match +
        " and i.workspace = ? and i.actor = ? and i.grant_id = ? and i.rev = ? and i.role = ?",
        context.tool, args.ref, context.workspaceId, context.actorId, context.grantId, context.revision, context.role);
      if (!found) return null;
      const { label, ...source } = found;
      return { source: { ...source, tool: context.tool, granted: true }, value: { label } };
    },
  }));
  return createMcpReadAdapter({ appId: manifest.id, url: manifest.mcp.url, reads }).open({
    manifest, issuer, jwks: keys, lookup, includeReadTarget: true, version: "1.0.0",
    redemptions: d1McpReadRedemptions(db),
  });
}

export default {
  async fetch(request, env) {
    if (request.url !== manifest.mcp.url) return new Response(null, { status: 404 });
    if (!platforms.has(env.DB)) platforms.set(env.DB, open(env.DB));
    return platforms.get(env.DB).fetch(request);
  },
};
