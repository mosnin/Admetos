import { sql } from "kysely";
import type { Sql } from "./limits.js";
import { z } from "zod";
import { makeSignature, constantTimeEqual } from "better-auth/crypto";
import { ORB_COUNT, SETUP_AGENT_NAME_MAX, SETUP_NAME_MAX } from "@admetos/contracts";
import { integrations } from "./company-integrations.js";
import { findOrgClaim, listUserOrgs } from "./org.js";
import { readSetup, commitSetup, SetupRefused, type SetupDeps } from "./setup.js";

const life = 3600;
export const ticketName = "__Host-admetos_orbit";
const cookie = (value: string, seconds: number) =>
  ticketName+"="+encodeURIComponent(value)+"; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age="+seconds;
export const clearOrbit = cookie("", 0);
const signature = (session: string, until: string, secret: string) =>
  makeSignature("welcome:orbit:"+session+":"+until, secret);

// The browser has no authority to choose a workspace, person or destination.
// Bind the short-lived continuation to this verified session, even across a provider return.
export async function orbitTicket(session: string, secret: string, later = false) {
  const until = String(Math.floor(Date.now()/1000)+life);
  return cookie(until+"."+await signature(later ? "later:"+session : session, until, secret), life);
}

export async function validOrbit(values: string[], session: string, secret: string) {
  if (values.length !== 1) return false;
  const [until, mac, extra] = values[0]!.split(".");
  if (!until || !mac || extra !== undefined || !/^\d{10}$/.test(until) || Number(until)<=Date.now()/1000) return false;
  return constantTimeEqual(mac, await signature(session, until, secret));
}

const firstIntent = "accounts.orbit.first.v1";

// An explicit return to a skipped choice is narrower than replaying setup.
// Never re-open a pre-existing workspace or replace a registered identity.
export async function deferredAgent(db: Sql, orgId: string) {
  const result = await sql`
    select 1 from "workspaceSetup" s join "workspaceSetupIntent" i
    on s."organizationId" = i."organizationId"
    where s."organizationId" = ${orgId} and i."key" = ${firstIntent}
      and i."response" <> '' and s."doneAt" is not null and s."agentId" is null
      and not exists (select 1 from "agentPrincipal" a where a."organizationId" = s."organizationId")
    limit 1`.execute(db);
  return result.rows.length === 1;
}

const action = z.discriminatedUnion("op", [
  z.object({op:z.literal("list")}).strict(),
  z.object({op:z.literal("link"), config:z.string().regex(/^[\w-]{1,128}$/)}).strict(),
  z.object({op:z.literal("finish"), reveal:z.literal(true).optional(), agent:z.object({
    name:z.string().trim().min(1).max(SETUP_AGENT_NAME_MAX),
    orb:z.number().int().min(0).max(ORB_COUNT-1)
  }).strict().nullable()}).strict(),
]);

export async function orbitStep(deps: SetupDeps, user: {id:string; name:string}, body: unknown, key?: string, later = false) {
  const op = action.safeParse(body);
  if (!op.success) throw new SetupRefused(400, "invalid_request", "Check the name and color");
  const input = op.data;
  const org = (await listUserOrgs(deps.db,user.id)).find(o=>o.personal);
  if (!org || (await findOrgClaim(deps.db, org.id, user.id))?.role !== "owner")
    throw new SetupRefused(403,"forbidden","No personal workspace");
  const state = await readSetup(deps,org);
  if (later) {
    if (input.op !== "finish") throw new SetupRefused(403,"forbidden","Agent identity only");
    if (!input.agent || !await deferredAgent(deps.security.db, org.id)) return {done:true,agent:state.agent};
    if (org.name.length > SETUP_NAME_MAX) throw new SetupRefused(409,"conflict","Workspace changed");
  } else if (state.done) return {done:true,agent:state.agent};
  if (input.op !== "finish") {
    if (!key) return {catalog:[],accounts:[]};
    return integrations(key, {person:user.id,org:org.id,callback:new URL("/welcome/steps",deps.issuer).href}, input);
  }
  // The original signup permits a 100-character display name. Keep it intact
  // and use a shorter personal workspace title only where the contract needs it.
  let workspaceName = org.name;
  if (workspaceName.length > SETUP_NAME_MAX) {
    const first = user.name.trim().split(/\s+/u)[0]!;
    workspaceName = Array.from(first).slice(0,23).join("") + "'s workspace";
  }
  const result = await commitSetup(deps, {org,userId:user.id,name:user.name,role:"owner",scopes:[]},
    {workspaceName,agent:input.agent,products:[],client:later ? state.client : null,invites:[]}, later ? "accounts.orbit.deferred.v1" : firstIntent);
  if (input.reveal && result.fresh && !later && result.state.done) {
    return {done:true,agent:result.state.agent,reveal:{
      id:crypto.randomUUID(), event:"signup.completed", entry:"direct", destination:"workspace",
      first:true, committed:true, verified:true, claimed:true, subject:user.id, workspace:org.slug
    }};
  }
  return {done:true,agent:result.state.agent};
}
