import { DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, type GuestAccess } from "@admetos/contracts";

export type Principal =
  | {
      kind: "person";
      guest?: Guest;
      filesSession?: string;
      orgId: string;
      userId: string;
      role: "owner" | "admin" | "member";
      personal: boolean;
      scopes: readonly string[];
      consent?: string | undefined;
    }
  | { kind: "agent"; orgId: string; agentId: string; scopes: readonly string[] }
  | { kind: "app"; orgId: string; appId: string; personal: boolean; selection?: { id: string; file: string } };

/** `link`: a file request acting for whoever holds it, by the request's share id. */
export type Actor = { type: "user" | "agent" | "app" | "link" | "system"; id: string };

export function actorOf(p: Principal): Actor {
  return p.kind === "person"
    ? { type: "user", id: p.userId }
    : p.kind === "agent"
      ? { type: "agent", id: p.agentId }
      : { type: "app", id: p.appId };
}

export function canRead(p: Principal): boolean {
  return p.kind === "app" ? true : p.scopes.includes(DRIVE_READ_SCOPE) || p.scopes.includes(DRIVE_WRITE_SCOPE);
}

export function canWrite(p: Principal): boolean {
  return p.kind === "app" ? true : p.scopes.includes(DRIVE_WRITE_SCOPE);
}

export type Person = Extract<Principal, { kind: "person" }>;

export interface Guest extends GuestAccess {
  item: string;
  recipientOrg: string;
}
