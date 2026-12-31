import type { DriveAt } from "../../../client/port";
import type { View } from "./model";
import type { DriveSpaceChoice } from "../../../client/types";
import { spaceFrom } from "../actions/locations";

const tabs = [
  ["home", "My files"],
  ["recent", "Recent"],
  ["starred", "Starred"],
  ["shared", "Shared with me"],
  ["apps", "Apps"],
  ["trash", "Trash"],
] as const;

export function listingAt(params: URLSearchParams, personal: boolean): { at: DriveAt; view: View; space: DriveSpaceChoice } {
  const raw = params.get("view");
  const space = spaceFrom(params.get("space"), personal);
  const query = params.get("q")?.trim().slice(0, 200);
  const folder = params.get("folder") || undefined;
  const view = query
    ? "search"
    : raw === "collection"
      ? "collection"
      : raw === "storage"
        ? raw
        : (tabs.find(([key]) => key === raw)?.[0] ?? "home");
  const own = space === "workspace" ? {} : { space };
  const at: DriveAt =
    view === "trash"
      ? params.get("space") === "apps"
        ? { trash: true, view: "apps" }
        : { trash: true, ...own }
      : view === "home"
        ? folder
          ? { folder }
          : own
        : { view, ...(view === "collection" ? { collection: params.get("collection") ?? "" } : {}), ...(query ? { query } : {}) };
  return { view, at, space };
}
