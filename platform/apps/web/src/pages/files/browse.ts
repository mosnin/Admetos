import { useMemo, useState } from "react";
import type { FilesBrowse, FilesFilters } from "@admetos/contracts";
import type { Member } from "../../client/types";
import { now } from "../../lib/format";
import type { View } from "./browser";
import type { DisplaySettings } from "./display";

type Chips = { label: string; value: string; kind: string; author: string; product: string; days: string };
const blank: Chips = { label: "", value: "", kind: "", author: "", product: "", days: "" };

export function useBrowse(view: View, display: DisplaySettings, members: Member[]) {
  const [chips, set] = useState(blank);
  const [local, setLocal] = useState<Pick<FilesBrowse, "sort" | "ascending">>({ sort: "default", ascending: true });
  const { label, value, kind, author, product, days } = chips;
  const { sort, ascending } = view === "home" ? display.current : local;
  const change = (patch: Partial<Chips>) => set((current) => ({ ...current, ...patch }));
  const clear = () => set(blank);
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
  const browse: FilesBrowse = { sort, ascending, ...(filtered ? { filters } : {}) };
  const order = (key: FilesBrowse["sort"]) => {
    const next = { sort: key, ascending: sort === key ? !ascending : key === "name" || key === "type" || key === "default" };
    if (view === "home") display.change(next);
    else setLocal(next);
  };
  const authors = [
    { value: "", label: "Added by" },
    { value: "me", label: "Me" },
    ...members.filter((m) => m.id.startsWith("usr_")).map((m) => ({ value: m.id, label: m.name || m.email })),
    { value: "agent", label: "Agents" },
    { value: "app", label: "Apps" },
    { value: "link", label: "Upload links" },
  ];
  return {
    chips,
    change,
    clear,
    filtered,
    browse,
    order,
    authors,
    defaults: !filtered && ascending && sort === (view === "home" ? "name" : "default"),
  };
}
export type BrowseControls = ReturnType<typeof useBrowse>;
