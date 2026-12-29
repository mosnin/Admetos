import { constantTimeEqual, generateRandomString, makeSignature } from "better-auth/crypto";
import { sql } from "kysely";
import {
  MCP_ACCESS_KEY_CLIENT, MCP_ACCESS_KEY_SCOPES, MCP_READ_GRANT_MAX, MCP_READ_LIST_LIMIT,
  McpBoundary, Slug, canonicalJson, formatMcpReadList, hasCredentialPrefix,
  mcpFixedReadListDigest, McpFixedReadInputs, mcpFixedReadInputs,
} from "@admetos/contracts";
import { currentTrace } from "@admetos/sdk/trace";
import { ACCESS_KEYS_PER_PERSON, ACCESS_KEY_NAME_MAX, newAccessKeySecret } from "./access-keys.js";
import { findOrg } from "./installations.js";
import type { Sql } from "./limits.js";
import { inspectLimits, receiptMarker } from "./mcp-boundaries.js";
import { readMenu, requestedReads, reviewReads } from "./mcp-read-review.js";
import { liveMembership, prospectiveMemberQuery, prospectiveKeyState } from "./mcp-identity.js";
import { listUserOrgs, type Db } from "./org.js";

export const READ_KEY_MINUTES = [15, 60, 480, 1440, 10080, 43200] as const;
const REVIEW_MS = 5 * 60_000;
const previewFields = ["intent", "name", "org", "minutes", "readList"];
const issueFields = [...previewFields, "confirm", "id", "start", "stamp"];
type Viewer = { userId: string; sessionId: string };
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

async function membership(store: Sql, workspace: string, userId: string, keyId: string) {
  const state = await prospectiveKeyState(store, keyId, userId, workspace);
  const org = state && liveMembership(workspace, state.identity);
  if (!state || !org) return;
  const { layers, via } = inspectLimits({
    kind: "person", userId, org, keyId, keyRequiresSelection: true, clientId: MCP_ACCESS_KEY_CLIENT,
  }, state.limits);
  if (layers.pop()?.revision !== 0) return;
  return { org, state, via, parents: layers.map(l => l.boundary) };
}

/** Choices only. Honor scope, client, binding, role and time limits.
 * The proposed key will supply its own mandatory individual selection. */
export async function fixedReadChoices(store: Sql, db: Db, userId: string, slug?: string, after?: string) {
  if (after !== undefined && (!slug || !Slug.safeParse(after).success)) return;
  const workspaces = await listUserOrgs(db, userId);
  const workspace = slug === undefined ? workspaces[0] : workspaces.find(w => w.slug === slug);
  if (!workspace) return;
  const actor = await membership(store, workspace.id, userId, "new-key");
  if (!actor || actor.org.slug !== workspace.slug) return;
  const menu = await readMenu(store, actor, MCP_ACCESS_KEY_SCOPES, after);
  return menu && { ...menu, workspaces };
}
export type FixedReadChoices = NonNullable<Awaited<ReturnType<typeof fixedReadChoices>>>;

/** Recompute on both submits. Never use a posted tool, app, binding or
 * scope as evidence that this actor can exercise it. Only the actor's own
 * account and current workspace membership can receive this key. */
async function prepare(
  store: Sql, adapter: Db, viewer: Viewer, secret: string, form: URLSearchParams, now: number,
) {
  const issue = form.get("intent") === "issue";
  const fields = issue ? issueFields : previewFields;
  const rawLimit = form.get("readGrantLimit");
  const binding = form.get(issue ? "inputReview" : "readInputs");
  const once = form.get("oncePerTool");
  if (once !== null && (once !== "yes" || rawLimit)) return;
  if (rawLimit && (!/^[1-9][0-9]{0,4}$/.test(rawLimit) || Number(rawLimit) > MCP_READ_GRANT_MAX)) return;
  const choices = form.getAll("choice");
  if (choices.length > MCP_READ_LIST_LIMIT || (issue && choices.length) ||
      form.size !== fields.length + choices.length + Number(rawLimit !== null) + Number(binding !== null) + Number(once !== null) ||
      fields.some(f => form.getAll(f).length !== 1) ||
      (issue ? form.get("confirm") !== "yes" : form.get("intent") !== "preview")) return;
  const id = issue ? form.get("id")! : "mak_" + generateRandomString(24, "a-z", "0-9");
  const start = issue ? Number(form.get("start")) : now;
  const name = form.get("name")!.trim().replace(/\s+/g, " ");
  const slug = form.get("org")!;
  const minutes = READ_KEY_MINUTES.find(n => String(n) === form.get("minutes"));
  if (!minutes || !Slug.safeParse(slug).success || !name || name.length > ACCESS_KEY_NAME_MAX ||
      /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) || hasCredentialPrefix(name) ||
      !/^mak_[a-z0-9]{24}$/.test(id) || !Number.isSafeInteger(start) || start > now || now >= start + REVIEW_MS ||
      (issue && (form.get("start") !== String(start) || form.get("stamp")!.length > 128))) return;
  const list = requestedReads(form.get("readList")!, choices);
  if (!list) return;
  // Submit literal arguments only for the first local review. Confirmation
  // carries a signed table of fingerprints, never another copy of the inputs.
  let fixedReadInputs: McpFixedReadInputs | undefined;
  let displayedInputs: string | undefined;
  if (binding !== null && issue) {
    if (binding.length > 1536 || !binding) return;
    try { fixedReadInputs = McpFixedReadInputs.parse(JSON.parse(binding)); }
    catch { return; }
    if (canonicalJson(fixedReadInputs) !== binding || fixedReadInputs.hashes.length !== list.rows.length) return;
  } else if (binding) {
    fixedReadInputs = await mcpFixedReadInputs(binding, list.rows.map(r => r.name), crypto.randomUUID());
    if (!fixedReadInputs) return;
    displayedInputs = JSON.stringify(JSON.parse(binding), null, 2);
  }
  if (once && !fixedReadInputs) return;
  const readGrantLimit = once ? list.rows.length : rawLimit ? Number(rawLimit) : undefined;
  const workspace = await findOrg(adapter, slug);
  if (!workspace || workspace.slug !== slug) return;

  const { userId } = viewer;
  const actor = await membership(store, workspace.id, userId, id);
  if (!actor || actor.org.slug !== slug) return;
  const { org, state } = actor;
  const reviewed = await reviewReads(store, actor, MCP_ACCESS_KEY_SCOPES, list, readGrantLimit, {
    fixedReadListDigest: await mcpFixedReadListDigest(org.id, userId, id, list),
    expiresAt: Math.ceil((start + minutes * 60_000) / 1000),
    ...(fixedReadInputs ? { fixedReadInputs } : {}), ...(once && { oncePerTool: true as const }),
  });
  if (!reviewed) return;
  const { access, scopes, apps } = reviewed;

  // A parent's current end also caps the credential itself. Extending
  // that parent later cannot move this key's absolute expiry.
  const expiresAt = Math.min(start + minutes * 60_000, (access.expiresAt ?? Infinity) * 1000);
  if (expiresAt <= now + 1000) return;
  const boundary = McpBoundary.parse({
    ...reviewed.boundary, expiresAt: Math.floor(expiresAt / 1000),
  });
  const revisions = state.limits.selections.map(r => [r.target!, r.ruleRevision ?? 0] as const)
    .sort(([a], [b]) => lexical(a, b));
  const readList = formatMcpReadList(list);
  const stamp = await makeSignature(canonicalJson([
    "admetos.fixed-read-key/v1", viewer.userId, viewer.sessionId, org, id, name, readList,
    start, minutes, expiresAt, revisions, boundary,
  ]), secret);
  if (issue && !constantTimeEqual(stamp, form.get("stamp")!)) return;
  const review = { id, name, slug, workspace: org.name, start, minutes, expiresAt, readList, stamp, scopes, apps, readGrantLimit,
    ...(once && { oncePerTool: true as const }), displayedInputs, inputReview: fixedReadInputs ? canonicalJson(fixedReadInputs) : undefined };
  return { issue, review, boundary, revisions, org, identity: state.identity, viewer };
}

type Prepared = NonNullable<Awaited<ReturnType<typeof prepare>>>;
export type FixedReadReview = Prepared["review"];

/** Single conditional statement, including the key, the receipt and both
 * audits via 0028, 0029 and 0038. A replay loses even if the original key was deleted.
 * No error path may retry a write or return the newly generated secret. */
async function commit(store: Sql, prepared: Prepared, ip: string | null) {
  const { review, viewer: { userId, sessionId }, org, identity, revisions, boundary } = prepared;
  const { id, name, expiresAt, start, scopes, readGrantLimit } = review;
  const { key, keyHash, hint } = await newAccessKeySecret();
  const now = Date.now();
  if (now < start || now >= start + REVIEW_MS || expiresAt <= now + 1000) return;
  const receipt = await receiptMarker(org.id, { kind: "key", userId, keyId: id }, 1, now, boundary);
  const { rows } = await sql<{ id: string }>`
    insert into "mcpIssueFixedRead" ("id","userId","organizationId","name","scopes","keyHash","hint",
      "membershipVersion","createdAt","expiresAt","boundary","receipt","ip","traceId")
    with principal as materialized (${prospectiveMemberQuery(userId, org.id)})
    select ${id}, ${userId}, ${org.id}, ${name}, ${JSON.stringify(scopes)}, ${keyHash}, ${hint},
      ${org.membershipVersion ?? null}, ${now}, ${expiresAt}, ${JSON.stringify(boundary)}, ${receipt},
      ${ip}, ${currentTrace()?.traceId ?? null}
    from principal p
    where (select count(*) from principal) = 1
      and p.role = ${identity.role} and p.verified = 1 and p.slug = ${org.slug} and p."orgName" = ${org.name}
      and p.version is ${identity.version} and p.teams = ${identity.teams}
      and unixepoch() < ${Math.floor(Math.min(start + REVIEW_MS, expiresAt) / 1000)}
      and not exists (select 1 from "auditLog" where id = ${"aud_fixed_" + id})
      and (select count(*) from "mcpAccessKey" where "userId" = ${userId}) < ${ACCESS_KEYS_PER_PERSON}
      and exists (
        select 1 from "session" s where s.id=${sessionId} and s."userId"=${userId}
          and case when typeof(s."expiresAt")='integer' then s."expiresAt"
            else unixepoch(s."expiresAt") * 1000 end > ${now})
      and not exists (
        select 1 from json_each(${JSON.stringify(revisions)}) r
        left join "mcpBoundary" b on b."organizationId"=${org.id} and b.selector=json_extract(r.value,'$[0]')
        where coalesce(b.revision,0) <> json_extract(r.value,'$[1]'))
    returning id`.execute(store);
  if (rows.length !== 1 || rows[0]!.id !== id) return;
  return { key, name, slug: org.slug, id, requiresSelection: true, fixedRead: true, readGrantLimit, oncePerTool: review.oncePerTool };
}

export async function fixedReadKey(
  store: Sql, adapter: Db, viewer: Viewer, secret: string, form: URLSearchParams, ip: string | null,
) {
  const prepared = await prepare(store, adapter, viewer, secret, form, Date.now());
  if (!prepared) return;
  if (!prepared.issue) return { kind: "review" as const, review: prepared.review };
  const minted = await commit(store, prepared, ip);
  return minted && { kind: "created" as const, minted };
}
