import { possibleInstants, wallClock } from "./local-time";
import type { DriveRole, FileAccess } from "@admetos/contracts";

export const roleRank = { none: 0, viewer: 1, commenter: 2, editor: 3 } as const;
export const roleNames = {
  viewer: "Can view",
  commenter: "Can comment",
  editor: "Can edit",
  none: "No access",
  upload: "Can upload",
} as const;

// A date field shows local minutes. Round-trip the exact instant, including
// seconds, when only the role changes. Never shift an invalid wall time.
export function localMinute(instant: string) {
  return wallClock(instant).slice(0, 16);
}

export function possibleTimes(input: string, original?: string | null): string[] {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(input)) return [];
  return possibleInstants(input).map((iso) => (original && original.slice(0, 16) === iso.slice(0, 16) ? original : iso));
}

export function formatGrantTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "shortOffset",
  });
}

// Exclude the grant being edited and every source ending at or before
// the selected instant. Team ceilings still apply to other direct grants.
export function remainingAccess(report: FileAccess, omit?: string, at?: string) {
  const end = at ? Date.parse(at) : undefined;
  let best: FileAccess["role"] = "none";
  const sources = report.sources.filter(
    (s) => (!omit || s.grant !== omit) && (end === undefined || !s.expiresAt || Date.parse(s.expiresAt) > end),
  );
  for (const s of sources) if (roleRank[s.role] > roleRank[best]) best = s.role;
  return { role: cap(report, best), sources };
}

export function cap(report: FileAccess, role: DriveRole | "none"): DriveRole | "none" {
  return report.ceiling && roleRank[role] > roleRank[report.ceiling] ? report.ceiling : role;
}
