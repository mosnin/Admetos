import type { BrowseControls } from "../browse";
import type { DriveAt } from "../../../client/port";
import type { DriveItem } from "../../../client/types";
import type { View, Action } from "./model";
import type { DisplaySettings } from "../display";
import { type ReactNode, useEffect, useState, useEffectEvent } from "react";
import { names, type SortKey } from "../formats";
import { useClient } from "../../../lib/data";
import { useOrganizer, forGroups } from "../organizer";
import { useOfflinePanel } from "../offline";
import { useRestrictions } from "../delivery";
import { useExposures } from "../security";
import { defaultAppearance } from "../appearance";
import type { ColumnContext } from "../list-columns";
import { allowed } from "../team-rights";
import { useSelection } from "./use-selection";
import { appName } from "../../../lib/format";
import { recentFirst } from "../actions/locations";
import { useBrowserKeys } from "./keyboard";

export interface BrowserProps {
  collection?: string;
  controls: BrowseControls;
  total?: number;
  at: DriveAt;
  scopeLabel: string;
  collecting: boolean;
  choose?: import("../picker").Choose;
  chooseFolder?: import("../picker").Choose;
  multiple?: boolean;
  pickerPlan?: import("../picker").PickerPlan;
  items: DriveItem[];
  view: View;
  draft: DriveItem | null;
  editing: string | null;
  recent: string[];
  display: DisplaySettings;
  personal: boolean;
  onName: (d: DriveItem, name: string | null) => Promise<boolean>;
  onOpen: (item: DriveItem, order: DriveItem[], details?: boolean) => void;
  onAction: (action: Action, items: DriveItem[], to?: DriveItem) => void;
  onDropFiles: (data: DataTransfer, folder: DriveItem) => void;
  onDragEnd: () => void;
  empty: ReactNode;
  busy: boolean;
  more?: boolean;
}

export const timeFilters = [
  { value: "", label: "Modified" },
  { value: "1", label: "Last day" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "365", label: "Last year" },
];

/** Join directory data and the current workspace once. Listing components
 * read this render's state. Only explicit user intents leave the panel. */
export function useBrowser(props: BrowserProps) {
  const { items, view, draft, editing, display, onOpen, onAction, busy } = props;
  const client = useClient();
  const org = useOrganizer();
  useEffect(() => org.drag.end, [org.drag.end]);
  const offline = useOfflinePanel();
  const trash = view === "trash" || props.controls.trashSearch;
  const restricted = useRestrictions(items, org.tick, trash);
  const pickItem = trash ? undefined : (props.choose ?? props.chooseFolder);
  const picking = !!pickItem && !!props.pickerPlan;
  const singlePick = picking && !props.multiple;
  const appBlocked = (item: DriveItem) => !!restricted[item.id]?.denied.includes("apps");
  const canPick = (item: DriveItem) => picking && !appBlocked(item) && !!props.pickerPlan?.([item]).additions.length;
  const exposures = useExposures(items, org.tick, trash || !!props.choose || !!props.chooseFolder);
  const locations = view !== "home" && view !== "apps";
  const removeRefs = async (items: DriveItem[]) => {
    if (!props.collection) return;
    await org.update(
      "Removing from collection",
      () =>
        forGroups(items, (group) =>
          client.files({ op: "bookmark", location: props.collection!, ids: group.map((i) => i.id), remove: true }),
        ),
      "Removed from collection. Originals kept.",
    );
  };
  const {
    chips: { kind, author, product, days, label, value: labelValue },
    clear: clearFilters,
    browse: { sort, ascending },
    authors,
  } = props.controls;
  const [over, setOver] = useState<string>();
  const { layout } = display.current;
  const resetForDraft = useEffectEvent(clearFilters);
  const draftId = draft?.id;
  useEffect(() => {
    if (draftId) resetForDraft();
  }, [draftId]);
  const all = items;
  const inspectHere = (d: DriveItem, preview = false) =>
    org.inspect(
      d,
      false,
      d.kind === "folder" || trash ? [] : all.filter((item) => item.kind !== "folder" && !item.trashedAt),
      preview ? "preview" : "",
    );
  const inspected = org.details?.id;
  const previewing = !!inspected && org.inspectorTab === "preview";
  useEffect(() => {
    if (previewing) document.querySelector(".files-entry[data-inspected=true]")?.scrollIntoView({ block: "nearest" });
  }, [inspected, previewing]);
  const appearance = org.settings.appearance ?? defaultAppearance;
  const { columns, mixed } = appearance;
  const ctx: ColumnContext = {
    columns,
    locations,
    products: view === "apps",
    time: trash ? "Trashed" : view === "recent" && sort === "default" && !columns.includes("opened") ? "Last opened" : "Modified",
  };
  const separate = !mixed && view !== "search";
  const foldersInView = all.filter((item) => item.kind === "folder");
  const fileRows = all.filter((item) => item.kind !== "folder");
  const shown = separate ? [...foldersInView, ...fileRows] : all;
  const rows = draft ? [draft, ...shown] : shown;
  const folderRows = draft ? [draft, ...foldersInView] : foldersInView;
  const grouped = separate && folderRows.length > 0 && fileRows.length > 0;
  const selection = useSelection({
    shown,
    scope: JSON.stringify([kind, author, product, days, label, labelValue]),
    tick: org.tick,
    single: singlePick,
    disabled: busy || !!editing || !!draft,
    more: props.more,
    total: props.total,
  });
  const { chosen, anyone, clear, toggle } = selection;
  const canArrange = chosen.every((d) => allowed(d, "arrange"));
  const canRemove = chosen.every((d) => allowed(d, "remove"));
  const canShare = chosen.every((d) => allowed(d, "share"));
  const sameSpace = chosen.every(
    (d) => !d.sharedSpace && (d.space || d.app === "drive") && d.space === chosen[0]?.space && d.app === chosen[0]?.app,
  );
  const scopeDetails = [
    props.scopeLabel,
    kind && (names[kind as keyof typeof names] ?? kind),
    author && (authors.find((a) => a.value === author)?.label ?? author),
    product && appName(product),
    days && timeFilters.find((t) => t.value === days)?.label,
    label && [org.profile.labels.find((l) => l.id === label)?.name, labelValue].filter(Boolean).join(" / "),
  ]
    .filter(Boolean)
    .join(" · ");
  const selectHint = props.more
    ? "Choose the " + shown.length + " loaded items or review all " + (props.total?.toLocaleString() ?? "") + " matches"
    : "Select all " + shown.length + " items";

  const batch = (action: Action) => {
    if (!busy && anyone) {
      onAction(action, chosen);
      clear();
    }
  };
  const keys = useBrowserKeys({
    shown,
    layout,
    trash,
    picking,
    singlePick,
    canRemove,
    selection,
    batch,
    onAction,
    setError: org.commands.setError,
  });
  const folders = recentFirst(
    items.filter((d) => d.kind === "folder" && !d.readOnly),
    props.recent,
  );
  const arrow = (key: SortKey) => (key !== sort || key === "default" ? "" : ascending ? " ↑" : " ↓");
  const open = (d: DriveItem, details = false) => {
    if (trash) {
      toggle(d);
      return;
    }
    if (offline && !offline.online && offline.has(d.id) && !details) {
      offline.view(d.id);
      return;
    }
    if (previewing) org.inspect(undefined);
    onOpen(d, fileRows, details);
  };

  return {
    props,
    org,
    offline,
    trash,
    selection,
    keys,
    scopeDetails,
    selectHint,
    arrow,
    listing: { shown, rows, folderRows, fileRows, grouped, layout, ctx },
    picker: { picking, singlePick, canPick, pickItem, appBlocked },
    access: { restricted, exposures, canArrange, canRemove, canShare, sameSpace },
    interactions: { inspected, previewing, over, setOver },
    actions: {
      open,
      inspectHere,
      batch,
      removeRefs,
      folders,
      contentUrl: (item: DriveItem) => client.driveContentUrl(item.id, { version: item.versionId, download: true }),
    },
  };
}

export type BrowserState = ReturnType<typeof useBrowser>;
