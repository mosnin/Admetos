import { z } from "zod";

/**
 * The closed scope vocabulary. Apps request a subset in their manifest; an org
 * admin grants it at install. A scope the platform does not enumerate is never
 * granted, so a manifest cannot invent authority.
 */
export const SCOPES = {
  openid: "Sign in",
  profile: "Name and avatar",
  email: "Email address",
  offline_access: "Stay signed in",
  "org:read": "Read the workspace's name, members and installed apps",
  "org:admin": "Manage members, apps and billing",
  "events:publish": "Publish events for this app",
  "events:subscribe": "Receive events other apps publish",
  "events:read": "See the workspace's activity",
  "collab:read": "Read discussions in collaboration rooms and Drive file discussions you can access",
  "collab:inbox": "Read your recent collaboration thread notifications without marking them read",
  "context:read": "Read company context (Company OS, Stored)",
  "context:write": "Write company context",
  "agents:read": "See the workspace's verified agents",
  "agents:act": "Act as an agent the workspace verified",
  "wallet:read": "Read the workspace wallet balance",
  "billing:summary": "Read the workspace balance and workspace-wide budget totals through MCP as an owner or admin",
  "wallet:charge": "Charge the workspace wallet within its limits",
  "wallet:govern": "Set the workspace wallet's budgets and caps",
  "cards:pay": "Pay with cards people granted to agents, within the limits they set",
  "drive:read": "Read the files you can see in Drive",
  "drive:write": "Add, change, move, trash and share files in Drive",
  "drive:app": "Keep this app's attachments in the workspace's Drive",
  "realtime:subscribe": "Receive live updates",
  "connections:read": "See which connected apps the workspace can use",
  "connections:use": "Use the workspace's connected apps, as far as each connection's grants allow",
  "research:read": "Search and read the web with citations, paid from the wallet",
  "research:run": "Start deep research tasks, paid from the wallet",
  "catalog:call": "Call read-only tools from the tool catalog, paid from the wallet",
  "messaging:read": "Read messages people send to it",
  "messaging:send": "Text people who chose it",
} as const;

export type Scope = keyof typeof SCOPES;
export const Scope = z.enum(Object.keys(SCOPES) as [Scope, ...Scope[]]);

/**
 * Scopes that are about a person: no installation grants them, and no agent
 * token carries them. `org:admin` stays with people too.
 */
export const PERSON_SCOPES = ["openid", "profile", "email", "offline_access", "org:admin"] as const satisfies readonly Scope[];

/** Parse a space-delimited scope string, dropping anything not enumerated. */
export function parseScopes(value: string | undefined | null): Scope[] {
  if (!value) return [];
  const out = new Set<Scope>();
  for (const part of value.split(/\s+/)) {
    if (part in SCOPES) out.add(part as Scope);
  }
  return [...out];
}

export function hasScope(granted: readonly string[] | string, needed: Scope): boolean {
  const list = typeof granted === "string" ? granted.split(/\s+/) : granted;
  return list.includes(needed);
}

/**
 * The event bus's access-token audience (RFC 8707 resource). Accounts issues
 * tokens for it only to clients of apps whose manifest requests a bus scope,
 * and the bus verifies nothing else. App audiences are `urn:admetos:app:<id>`,
 * so no app can share it.
 */
export const EVENTS_AUDIENCE = "urn:admetos:events";

/**
 * The scopes a bus token may carry: the bus routes that need them and nothing
 * else, so a consented app-private scope never reaches the bus audience.
 * `org:admin` is here for the bus's consent routes.
 */
export const EVENTS_SCOPES = ["events:publish", "events:subscribe", "events:read", "realtime:subscribe", "org:admin"] as const satisfies readonly Scope[];

/** Whether scopes an app requests need the bus: any events or realtime scope (not `org:admin` alone). */
export function needsEventsAudience(scopes: readonly string[]): boolean {
  return scopes.some((s) => s === "events:publish" || s === "events:subscribe" || s === "events:read" || s === "realtime:subscribe");
}
