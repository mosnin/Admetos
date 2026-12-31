import type { DriveAt } from "../../../client/port";
import type { DriveSpaceChoice, Member, Team, DriveItem } from "../../../client/types";

/** A folder as one zip (ADR 0053 decision 21): a navigation, as a file's download is. */
export const zipUrl = (id: string) => `/api/drive/folders/${encodeURIComponent(id)}/zip`;

const RECENT_MAX = 8;

/** Folders in the order "Move to" offers them: the ones moved into most recently first, then the rest as listed. */
export function recentFirst<T extends { id: string }>(folders: T[], recent: string[]): T[] {
  const rank = new Map(recent.map((id, i) => [id, i]));
  return [...folders].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}

/** The recent list with `id` moved to the front. */
export const withRecent = (recent: string[], id: string): string[] => [id, ...recent.filter((x) => x !== id)].slice(0, RECENT_MAX);

/** The cache key of one listing, so the page, the move picker and tests agree on it. */
export function driveKey(at: DriveAt): string {
  if (at.browse || at.highlights || at.collection) return JSON.stringify(["browse", at]);
  if (at.view) return JSON.stringify(["files", at.view, at.query ?? "", at.cursor ?? "", !!at.trash]);
  const mine = at.space && at.space !== "workspace" ? `:${at.space}` : "";
  return at.trash ? `drive:trash${mine}` : at.folder ? `drive:${at.folder}` : `drive${mine}`;
}

/** The space a page address names: the workspace's unless a team workspace names the viewer's own or a team's. */
export function spaceFrom(raw: string | null, personal: boolean): DriveSpaceChoice {
  if (personal || !raw) return "workspace";
  return raw === "private" || /^team:[A-Za-z0-9_]{1,64}$/.test(raw) ? (raw as DriveSpaceChoice) : "workspace";
}

/** The spaces the switcher offers: the workspace's, the viewer's own, then each team they are in, by name. */
export function spaceOptions(
  people: { members: Member[]; teams: Team[] } | null,
  viewerId: string | undefined,
): { value: DriveSpaceChoice; label: string }[] {
  const mine = new Set(people?.members.find((m) => m.id === viewerId)?.teams ?? []);
  const teams = (people?.teams ?? []).filter((t) => mine.has(t.id)).sort((a, b) => a.name.localeCompare(b.name));
  return [
    { value: "workspace", label: "Workspace" },
    { value: "private", label: "Only me" },
    ...teams.map((t) => ({ value: `team:${t.id}` as const, label: t.name })),
  ];
}

/** Where the move picker opens: where the file itself lives (a search result may be in either space), else the page's place. */
export function moveFrom(
  item: DriveItem,
  page: { space: DriveSpaceChoice; folder: string | null },
): { space: DriveSpaceChoice; start: string | null } {
  return { space: item.space ?? page.space, start: item.folder !== undefined ? item.folder : page.folder };
}
