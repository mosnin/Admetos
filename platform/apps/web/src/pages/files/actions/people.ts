import type { DriveItem, DriveShareView } from "../../../client/types";
import { appName } from "../../../lib/format";

export const authorOf = (d: DriveItem) =>
  d.by.name ??
  (d.by.kind === "agent" ? "An agent" : d.by.kind === "app" ? appName(d.app) : d.by.kind === "link" ? "Upload link" : "A teammate");

/** People whose name matches what was typed: names starting with it first, then any word starting with it, then any containing it. */
export function matchPeople<T extends { label: string }>(people: T[], q: string): T[] {
  const t = q.trim().toLowerCase();
  if (!t) return [];
  const rank = (p: T) => {
    const n = p.label.toLowerCase();
    return n.startsWith(t) ? 0 : n.split(/\s+/).some((w) => w.startsWith(t)) ? 1 : n.includes(t) ? 2 : 3;
  };
  return people
    .map((p) => [p, rank(p)] as const)
    .filter(([, r]) => r < 3)
    .sort((a, b) => a[1] - b[1])
    .map(([p]) => p);
}

/**
 * Who a share is with, in words: the name Drive gave, else the one the workspace's members and agents list has
 * for that id, else a plain word. An id is never shown.
 */
export function shareLabel(s: DriveShareView, names?: ReadonlyMap<string, string>): string {
  if (s.kind === "link") return s.role === "upload" ? "Upload link" : "Anyone with the link";
  if (s.kind === "team") return s.ref && names?.get(s.ref) ? `${names.get(s.ref)} team` : "Workspace team";
  if (s.kind === "workspace") return s.name ? `Everyone in ${s.name}` : "Another workspace";
  return s.name ?? (s.ref ? names?.get(s.ref) : undefined) ?? (s.kind === "agent" ? "An agent" : "Someone");
}

/** The workspace owner and administrators can change the edit-link policy. */
export function mayAllowEditLinks(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}
