import { useMemo, useState } from "react";
import type { FilesBrowse, FilesFilters } from "@admetos/contracts";
import type { Member } from "../../client/types";
import { parseSearch, searchText } from "../../lib/files-search";
import { now } from "../../lib/format";
import type { View } from "./browser/model";
import type { DisplaySettings } from "./display";

type Chips = { label: string; value: string; kind: string; author: string; product: string; days: string };
const blank: Chips = { label: "", value: "", kind: "", author: "", product: "", days: "" };

export function useBrowse(
  view: View,
  display: DisplaySettings,
  members: Member[],
  search?: { value: string; apply: (v: string) => void },
  mixed = false,
) {
  const [localChips, set] = useState(blank);
  const { query, filters: f = {} } = parseSearch(search?.value ?? "", true);
  const chips: Chips = search
    ? {
        kind: f.type ?? "",
        author: f.creator ?? f.by ?? "",
        product: f.product ?? "",
        days: f.modifiedDays ? String(f.modifiedDays) : "",
        label: f.label ?? "",
        value: f.value ?? "",
      }
    : localChips;
  const [local, setLocal] = useState<Pick<FilesBrowse, "sort" | "ascending">>({ sort: "default", ascending: true });
  const { label, value, kind, author, product, days } = chips;
  const { sort, ascending } = view === "home" ? display.current : local;
  const change = (patch: Partial<Chips>) => {
    if (!search) return set((current) => ({ ...current, ...patch }));
    const n = { ...chips, ...patch };
    search.apply(
      searchText(query, {
        ...f,
        label: n.label || undefined,
        value: n.value || undefined,
        type: (n.kind as FilesFilters["type"]) || undefined,
        product: n.product || undefined,
        modifiedDays: Number(n.days) || undefined,
        creator: n.author.startsWith("usr_") ? n.author : undefined,
        by: (n.author.startsWith("usr_") ? undefined : (n.author as FilesFilters["by"])) || undefined,
      }),
    );
  };
  const clear = () => (search ? search.apply(query) : set(blank));
  const filtered = !!(label || kind || author || product || days);
  const modifiedSince = useMemo(() => (days ? Math.max(0, now() - Number(days) * 86400000) : undefined), [days]);
  const by = author.startsWith("usr_") ? { creator: author } : author ? { by: author as FilesFilters["by"] } : {};
  const filters: FilesFilters = {
    label: label || undefined,
    value: value || undefined,
    ...by,
    type: (kind as FilesFilters["type"]) || undefined,
    product: product || undefined,
    modifiedSince,
  };
  const browse: FilesBrowse = { sort, ascending, ...(mixed ? { mixed } : {}), ...(!search && filtered ? { filters } : {}) };
  const order = (key: FilesBrowse["sort"]) => {
    const next = { sort: key, ascending: sort === key ? !ascending : key === "name" || key === "type" || key === "default" };
    if (view === "home") display.change(next);
    else setLocal(next);
  };
  const authors = [
    { value: "", label: "Added by" },
    { value: "me", label: "Me" },
    { value: "others", label: "Other members" },
    ...members.filter((m) => m.id.startsWith("usr_")).map((m) => ({ value: m.id, label: m.name || m.email })),
    { value: "agent", label: "Agents" },
    { value: "app", label: "Apps" },
    { value: "link", label: "Upload links" },
  ];
  return {
    chips,
    trashSearch: view === "search" && f.in === "trash",
    incompatibleSharing: f.in === "trash" && !!(f.sharedBy || f.recipient || f.via),
    change,
    clear,
    filtered,
    browse,
    order,
    authors,
    defaults: !mixed && !filtered && ascending && sort === (view === "home" ? "name" : "default"),
  };
}
export type BrowseControls = ReturnType<typeof useBrowse>;
