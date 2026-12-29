import { constantTimeEqual, makeSignature } from "better-auth/crypto";
import { sql } from "kysely";
import { MCP_AUDIENCE, Slug } from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import type { Sql } from "./limits.js";
import { clientFields, recordId, registration, type ClientRecord } from "./mcp-registration.js";

const PAGE = 12;
const REVIEW_SECONDS = 300;
type Identity = { userId: string; sessionId: string };
type Owner = { org: string; workspace: string; slug: string; membership: string; version: number | null };
type Entry = { id: string; name: string | null; mode: number; disabled: number; ticketed: number; activeRegistration: number };
type ConsentRow = Owner & Entry & ClientRecord & {
  grantRevision: number; created: string | number; bound: number; scopes: string;
};
const owner = (who: Identity, slug: string) => sql`select o.id as org,o.name as workspace,o.slug,
    m.id as membership,v.version
  from organization o join member m on m."organizationId"=o.id and m."userId"=${who.userId}
  join "user" u on u.id=m."userId" and u."emailVerified"=1
  join session s on s."userId"=m."userId" and s.id=${who.sessionId}
    and (case when typeof(s."expiresAt")='integer' then s."expiresAt" else unixepoch(s."expiresAt")*1000 end)
      > unixepoch()*1000 + cast(substr(strftime('%f','now'),4) as integer)
  left join "membershipVersion" v on v."userId"=m."userId" and v."organizationId"=o.id
  where o.slug=${slug} limit 2`;

// The original consent remains revocable even if the registration has
// since been disabled, changed or detached from the MCP resource.
const resource = sql`exists (select 1 from "oauthClientResource" r
  where r."clientId"=c."clientId" and r."resourceId"=${MCP_AUDIENCE})`;
const managed = sql`(a."mcpBound"=1 or (c."softwareId" is null and c."tokenEndpointAuthMethod"='none' and ${resource}))`;
const fields = sql`a.id,c.name,coalesce(c.disabled,0) as disabled,a."mcpReadMode" as mode,
  ${resource} as "activeRegistration",
  exists(select 1 from "mcpReadApproval" f where f."consentId"=a.id and f.tickets is not null) as ticketed`;

function card(row: Entry) {
  const name = row.name?.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  return {
    target: "client:" + row.id, suffix: row.id.slice(-8), name: name ? [...name].slice(0, 120).join("") : "Unnamed client",
    task: row.ticketed === 1, firstReads: row.mode === 1, listed: !row.disabled && !!row.activeRegistration,
  };
}

export async function personalConnections(db: Sql, who: Identity, slug: string, after?: string) {
  if (!Slug.safeParse(slug).success || (after !== undefined && !recordId.test(after))) return;
  // A directory of one user's grants only, including dormant approvals.
  // Page on consent ids, never names, URLs or caller-supplied identities.
  const { rows } = await sql<Owner & Entry>`with actor as materialized (${owner(who, slug)}),
    entries as (select ${fields}
      from "oauthConsent" a indexed by "oauthConsent_mcp_targets"
      join "oauthClient" c on c."clientId"=a."clientId"
      where a."referenceId"=(select org from actor) and a."userId"=${who.userId}
        and a.id>${after ?? ""} and ${managed}
      order by a.id limit ${PAGE + 1})
    select actor.*, entries.* from actor left join entries on true
      where (select count(*) from actor)=1 order by entries.id`.execute(db);
  const first = rows[0];
  if (!first || first.slug !== slug) return;
  const entries = rows.filter(row => !!row.id);
  return { slug, workspace: first.workspace, cards: entries.slice(0, PAGE).map(card),
    next: entries.length > PAGE ? entries[PAGE - 1]?.id : undefined };
}
export type PersonalConnections = NonNullable<Awaited<ReturnType<typeof personalConnections>>>;

function selected(who: Identity, slug: string, id: string) {
  return sql<ConsentRow>`select p.*,${fields},${clientFields},a."mcpRevision" as "grantRevision",
    a."mcpBound" as bound,a."createdAt" as created,a.scopes
    from (${owner(who, slug)}) p
    join "oauthConsent" a on a."referenceId"=p.org and a."userId"=${who.userId} and a.id=${id}
    join "oauthClient" c on c."clientId"=a."clientId" where ${managed} limit 2`;
}

// Compare exactly the reviewed connection. Spending a ticket or rotating
// a token cannot keep a client alive while the user is revoking access.
export async function disconnectReview(
  db: Sql, who: Identity, slug: string, target: string, secret: string, confirmation?: string,
) {
  const id = target.slice(7);
  if (!target.startsWith("client:") || !recordId.test(id) || !Slug.safeParse(slug).success) return;
  const now = Math.floor(Date.now() / 1000);
  const deadline = confirmation === undefined ? now + REVIEW_SECONDS : Number(/^d1\.([1-9][0-9]{0,11})\./.exec(confirmation)?.[1]);
  if (!(deadline > now && deadline <= now + REVIEW_SECONDS)) return;
  const query = selected(who, slug, id);
  const { rows } = await query.execute(db);
  const row = rows[0];
  if (rows.length !== 1 || !row?.clientId || !row.registrationId || row.slug !== slug || row.id !== id) return;
  const client = await registration(row);
  const signature = await makeSignature(JSON.stringify([
    "admetos.mcp.disconnect/v1", deadline, who.userId, who.sessionId, row.org, row.workspace, row.slug,
    row.membership, row.version, id, row.created, row.clientId, row.registrationId, row.revision, row.name,
    row.grantRevision, row.bound, row.scopes, row.ticketed, row.mode, row.disabled, row.activeRegistration,
    client?.pin.binding,
  ]), secret);
  const proof = `d1.${deadline}.${signature}`;
  if (confirmation !== undefined && (confirmation.length !== proof.length || !/^[\x21-\x7e]+$/.test(confirmation) ||
      !constantTimeEqual(confirmation, proof))) return;

  const commit = async () => {
    if (confirmation === undefined) return false;
    const { rows: saved } = await sql<{ id: string }>`
      insert into "mcpDisconnect" (id,"userId",org,"clientId",revision,"sessionId",deadline,trace)
      with live as materialized (${query})
      select id,${who.userId},org,"clientId","grantRevision",${who.sessionId},cast(${deadline} as integer),${currentTrace()?.traceId ?? null}
        from live where (select count(*) from live)=1 and org=${row.org} and workspace=${row.workspace}
        and membership=${row.membership} and version is ${row.version}
        and created=${row.created} and "clientId"=${row.clientId} and "registrationId"=${row.registrationId}
        and revision=${row.revision} and name is ${row.name} and "grantRevision"=${row.grantRevision}
        and bound=${row.bound} and scopes=${row.scopes} and ticketed=${row.ticketed} and mode=${row.mode}
        and disabled=${row.disabled} and "activeRegistration"=${row.activeRegistration}
      returning id`.execute(db);
    return saved.length === 1 && saved[0]?.id === id;
  };
  return { slug, workspace: row.workspace, entry: card(row), proof, deadline, commit,
    origins: client?.origins, binding: client?.pin.binding, dpop: row.dpop === 1 };
}
export type DisconnectReview = NonNullable<Awaited<ReturnType<typeof disconnectReview>>>;

/** The provider's authenticated delete already targets one exact consent.
 * Preserve that API while sharing the atomic termination with the UI. */
export async function providerWithdrawal(store: Sql, who: Identity, id: string) {
  type Pending = { id: string; org: string | null; clientId: string; revision: number; mcp: number };
  const { rows: [record] } = await sql<Pending>`select a.id, a."referenceId" as org, a."clientId",
      a."mcpRevision" as revision, ${managed} as mcp
    from "oauthConsent" a join "oauthClient" c on c."clientId"=a."clientId"
    where a.id=${id} and a."userId"=${who.userId}`.execute(store);
  if (!record) return;
  if (!record.mcp) {
    return { kind: "other" as const, clientId: record.clientId, userId: who.userId, referenceId: record.org };
  }
  if (!record.org) return;
  const { rows } = await sql<{ id: string }>`insert into "mcpDisconnect"
      (id,"userId",org,"clientId",revision,"sessionId",deadline,trace)
    select id,"userId","referenceId","clientId","mcpRevision",${who.sessionId},unixepoch()+60,${currentTrace()?.traceId ?? null}
      from "oauthConsent" where id=${id} and "userId"=${who.userId} and "clientId"=${record.clientId}
        and "referenceId"=${record.org} and "mcpRevision"=${record.revision}
    returning id`.execute(store);
  if (rows.length === 1 && rows[0]?.id === id) return { kind: "ended" as const };
}
