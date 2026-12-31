import { generateRandomString } from "better-auth/crypto";
import { sql } from "kysely";
import { argumentsHash, ToolPolicyDeclaration, pendingToolChanges, toolChanges, type ToolChange } from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import { pinnedTools } from "./installations.js";
import type { Sql } from "./limits.js";
import { D1_QUERY_LIMIT, queryMeter } from "./queries.js";

/** The stored tag is an optimistic version, never an identity or an authorization. */
export function toolReviewId(metadata: unknown): string | null {
  let raw = metadata;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  return raw && typeof raw === "object" && "admetosReview" in raw && typeof raw.admetosReview === "string"
    ? raw.admetosReview : null;
}

export interface RegisteredWebClient { clientId: string; uri?: string | null; metadata?: unknown }

/** Detect another edit between rendering the operator form and submitting it. */
export async function registrationRevision(client?: RegisteredWebClient | null): Promise<string> {
  if (!client) return "unregistered";
  return argumentsHash({
    protocol: "accounts.web-registration.v1", clientId: client.clientId,
    uri: client.uri ?? null, review: toolReviewId(client.metadata),
  });
}

/** Stage the comparison. Only the matching provider write can capture and publish it. */
export async function prepareToolReview(db: Sql, input: {
  actorId: string;
  ip: string | null;
  appId: string;
  clientId: string;
  previous: ToolPolicyDeclaration[];
  revision: string | null;
  declarations: ToolPolicyDeclaration[];
}): Promise<{ id: string; changed: boolean }> {
  const { actorId, ip, appId, clientId, previous, revision, declarations } = input;
  const changes = toolChanges(previous, declarations);
  const names = (kind: ToolChange["kind"]) => changes.filter((c) => c.kind === kind).map((c) => c.tool).join(" ");
  const summary = { added: names("added"), loosened: names("loosened"), tightened: names("tightened"), removed: names("removed") };
  const id = "aud_" + generateRandomString(24, "a-z", "A-Z", "0-9");
  await sql`insert into "toolReview"
    ("id", "appId", "clientId", "actorId", "ip", "traceId", "expires", "revision", "previous", "summary", "declarations")
    values (${id}, ${appId}, ${clientId}, ${actorId}, ${ip}, ${currentTrace()?.traceId ?? null}, unixepoch() + 300,
      ${revision}, ${JSON.stringify(previous)}, ${changes.length ? JSON.stringify(summary) : null}, ${JSON.stringify(declarations)})`.execute(db);
  return { id, changed: changes.length > 0 };
}

/** Remove abandoned reviews. Expired reviews cannot activate even before this sweep. */
export async function expireToolReviews(db: Sql): Promise<void> {
  await sql`delete from "toolReview" where "id" in (select "id" from "toolReview"
    where "expires" <= unixepoch() order by "expires" limit 128)`.execute(db);
}

const MAX_GROUPS = 32;
const PIN_BYTES = 256 * 1024;
const MAX_PAGES = 8;
const QUERY_RESERVE = 128;

interface Release { id: string; declarations: string }
interface Group { seq: number; pin: string | null }

/**
 * At most 24 statements per invocation. A large pin gets a page of its own.
 * Members never cross the SQL boundary. A stale read is harmless. Each update
 * consumes only still-pending groups of that particular immutable snapshot.
 */
export async function drainToolReleases(db: Sql, appId?: string): Promise<number> {
  const meter = queryMeter();
  let applied = 0;
  for (let step = 0; step < MAX_PAGES; ++step) {
    if (meter && meter.used() + 3 > D1_QUERY_LIMIT - QUERY_RESERVE) break;
    const filter = appId === undefined ? sql`` : sql`where "appId" = ${appId}`;
    const release = (await sql<Release>`select "id", "declarations" from "toolRelease" ${filter} order by "seq" limit 1`.execute(db)).rows[0];
    if (!release) break;
    const groups = (await sql<Group>`
      with page as (
        select "seq", "pin" from "toolReleaseGroup" where "releaseId" = ${release.id} order by "seq" limit ${MAX_GROUPS}
      ), measured as (
        select "seq", "pin", row_number() over (order by "seq") as n,
          sum(coalesce(length(cast("pin" as blob)), 0)) over (order by "seq") as bytes from page
      )
      select "seq", "pin" from measured where n = 1 or bytes <= ${PIN_BYTES} order by "seq"`.execute(db)).rows;
    if (!groups.length) continue; // Another worker finished this release.
    const current = ToolPolicyDeclaration.array().parse(JSON.parse(release.declarations));
    const counts = new Map<string | null, number>();
    const byGroup: Record<string, number> = {};
    for (const { seq, pin } of groups) {
      if (!Number.isSafeInteger(seq) || seq < 1) throw new Error("Invalid tool release group");
      let pending = counts.get(pin);
      if (pending === undefined) {
        pending = pendingToolChanges(pinnedTools(pin) ?? [], current).length;
        counts.set(pin, pending);
      }
      byGroup[seq] = pending;
    }
    const update = JSON.stringify(byGroup);
    const result = await sql<{ seq: number }>`update "toolReleaseGroup"
      set "pending" = json_extract(${update}, '$."' || "seq" || '"')
      where "releaseId" = ${release.id} and "pending" is null
        and "seq" in (select cast(key as integer) from json_each(${update}))
      returning "seq"`.execute(db);
    applied += result.rows.length;
  }
  return applied;
}
