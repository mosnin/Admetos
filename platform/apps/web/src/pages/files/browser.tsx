import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { FilesView } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { Menu, type MenuItem } from "../../components/data";
import { Book, Calculator, Camera, Cube, Folder, Music, Star } from "../../components/icons";
import { Button } from "../../components/ui";
import { folderColor, type DisplaySettings } from "./display";
import { useClient } from "../../lib/data";
import { appName, now, stamp } from "../../lib/format";
import { Author, authorOf, NameEdit, NEW_FOLDER, recentFirst, zipUrl } from "./actions";
import { displayBytes, format, MiB, names, sortItems, type SortKey } from "./formats";

export type View = FilesView | "trash" | "home";
export type Action =
  "move" | "trash" | "restore" | "purge" | "copy" | "rename" | "link" | "share" | "star" | "unstar" | "forget" | "download" | "location" | "color";
export const dragType = "application/x-admetos-files";
const icons = { folder: Folder, document: Book, sheet: Calculator, slides: Book, image: Camera, zip: Cube, audio: Music };

/** Fetch only visible thumbnails, never start playback in the grid. */
function VideoStill({ src, fallback }: { src: string; fallback: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver((entries) => setNear(!!entries[0]?.isIntersecting), { rootMargin: "80px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <span className="files-video-still" aria-hidden="true">
      <video tabIndex={-1} ref={ref} src={near ? src + "#t=0.04" : undefined} muted playsInline preload="metadata" onError={fallback} />
      <span className="files-play" />
    </span>
  );
}

function TextSample({ text, kind, label }: { text: string; kind: string; label: string }) {
  return (
    <span className="files-sample" data-kind={kind} aria-hidden="true">
      <span dir="auto">{text.trim()}</span>
      <b>{label}</b>
    </span>
  );
}

export function Tile({ d, large = false }: { d: DriveItem; large?: boolean }) {
  const client = useClient();
  const { kind, label } = format(d);
  const [failed, setFailed] = useState(false);
  const Icon = icons[kind as keyof typeof icons];
  const image =
    kind === "image" && !d.trashedAt && !failed && (d.thumbnail || (d.sizeBytes != null && d.sizeBytes <= 3 * MiB && large && !!d.versionId));
  if (image)
    return (
      <img
        className="files-thumb"
        alt=""
        decoding="async"
        loading="lazy"
        onError={() => setFailed(true)}
        src={
          d.thumbnail
            ? "/api/drive/files/" + encodeURIComponent(d.id) + "/thumbnail?v=" + encodeURIComponent(d.versionId ?? d.updatedAt)
            : client.driveContentUrl(d.id, { version: d.versionId })
        }
      />
    );
  if (large && !d.trashedAt) {
    if (kind === "video" && !failed && d.mediaType?.startsWith("video/") && d.versionId && (d.sizeBytes ?? Infinity) <= 32 * MiB)
      return <VideoStill src={client.driveContentUrl(d.id, { version: d.versionId })} fallback={() => setFailed(true)} />;
    if (d.sample?.trim() && ["code", "document", "sheet", "pdf"].includes(kind)) return <TextSample text={d.sample} kind={kind} label={label} />;
  }
  return (
    <span className="files-type" aria-hidden="true" data-kind={kind} data-large={large} style={{ color: folderColor(d) }}>
      {kind === "video" ? (
        <span className="files-play" />
      ) : Icon ? (
        <Icon variant={kind === "folder" ? "solid" : undefined} size={large ? 42 : kind === "folder" ? 25 : 19} />
      ) : (
        <b>{kind === "code" ? "</>" : kind === "pdf" ? "PDF" : label.slice(0, 3)}</b>
      )}
    </span>
  );
}

export function Options({
  children,
  label,
  items,
  align,
  beside,
  buttonClass,
}: {
  children: ReactNode;
  label: string;
  items: MenuItem[];
  align?: "start" | "end";
  beside?: boolean;
  buttonClass?: string;
}) {
  return (
    <Menu
      label={label}
      items={items}
      align={align ?? "end"}
      beside={beside}
      trigger={({ open, toggle, ref }) => (
        <button
          type="button"
          ref={ref}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={label}
          title={label}
          className={buttonClass ?? "files-glyph files-more"}
          onClick={toggle}
        >
          {children}
        </button>
      )}
    />
  );
}

type Choice = { value: string; label: string };
export function Filter({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Choice[] }) {
  return (
    <label className="files-select" data-active={!!value}>
      <span>{options.find((o) => o.value === value)?.label ?? label}</span>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        {options.map((o) => (
          <option value={o.value} key={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

interface Props {
  choose?: (item: DriveItem) => void;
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

const timeFilters = [
  { value: "", label: "Modified" },
  { value: "1", label: "Last day" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "365", label: "Last year" },
];
const sortLabels = { name: "Name", type: "File type", updated: "Modified", size: "File size", default: "Default order" };
const kindChoices = [{ value: "", label: "Type" }, ...Object.entries(names).map(([value, label]) => ({ value, label }))];
const distinct = (items: DriveItem[], read: (item: DriveItem) => string) => [...new Set(items.map(read))].sort();
const selectionMax = 100;

/** Selection never crosses a location. A bulk action takes an explicit
 * snapshot of visible ids, even if a realtime refresh reorders them. */
export function Browser(props: Props) {
  const { items, view, draft, editing, display, onName, onOpen, onAction, busy } = props;
  const client = useClient();
  const trash = view === "trash";
  const [kind, setKind] = useState("");
  const [author, setAuthor] = useState("");
  const [product, setProduct] = useState("");
  const [days, setDays] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [over, setOver] = useState<string>();
  const { layout } = display.current;
  const [localOrder, setLocalOrder] = useState<{ sort: SortKey; ascending: boolean }>({ sort: "default", ascending: true });
  const { sort, ascending } = view === "home" ? display.current : localOrder;
  const [warning, setWarning] = useState("");
  const filtered = !!(kind || author || product || days);
  const clear = () => {
    setSelected(new Set());
    setWarning("");
    anchor.current = null;
  };
  const clearFilters = () => {
    setKind("");
    setAuthor("");
    setProduct("");
    setDays("");
  };
  useEffect(() => {
    if (draft) clearFilters();
  }, [draft?.id]);
  useEffect(() => {
    clear();
  }, [kind, author, product, days]);
  const all = useMemo(
    () =>
      sortItems(
        items.filter(
          (d) =>
            (!kind || format(d).kind === kind) &&
            (!author || authorOf(d) === author) &&
            (!product || d.app === product) &&
            (!days || Date.parse(d.trashedAt ?? d.updatedAt) >= now() - Number(days) * 86400000),
        ),
        sort,
        ascending,
      ),
    [items, kind, author, product, days, sort, ascending],
  );
  const shown = [...all];
  if (layout === "grid" && sort === "default") shown.sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder"));
  const rows = draft ? [draft, ...shown] : shown;
  const folderRows = rows.filter((d) => d.kind === "folder");
  const fileRows = rows.filter((d) => d.kind !== "folder");
  const grouped = layout === "grid" && folderRows.length > 0 && fileRows.length > 0;
  const chosen = shown.filter((d) => selected.has(d.id));
  const anyone = chosen.length > 0;
  const canWrite = chosen.every((d) => !d.readOnly);
  const sameSpace = chosen.every(
    (d) => !d.sharedSpace && (d.space || d.app === "drive") && d.space === chosen[0]?.space && d.app === chosen[0]?.app,
  );
  const everyone = chosen.length === Math.min(selectionMax, shown.length) && chosen.length > 0;
  const select = (ids: string[]) => {
    setWarning(ids.length > selectionMax ? "Select up to 100 items at a time. The first 100 are selected." : "");
    setSelected(new Set(ids.slice(0, selectionMax)));
  };
  const toggle = (d: DriveItem, range = false) => {
    const next = new Set(chosen.map((s) => s.id));
    const from = shown.findIndex((row) => row.id === anchor.current);
    if (range && from >= 0) {
      const until = shown.indexOf(d);
      for (const item of shown.slice(Math.min(from, until), Math.max(from, until) + 1)) next.add(item.id);
    } else {
      if (!next.delete(d.id)) next.add(d.id);
      anchor.current = d.id;
    }
    select([...next]);
  };
  const selectAll = () => (everyone ? clear() : select(shown.map((d) => d.id)));
  const batch = (action: Action) => {
    if (!busy && anyone) {
      onAction(action, chosen);
      clear();
    }
  };
  const folders = recentFirst(
    items.filter((d) => d.kind === "folder" && !d.readOnly),
    props.recent,
  );
  const products = distinct(items, (d) => d.app);
  const authors = distinct(items, authorOf);
  const order = (key: SortKey) => {
    const next = { sort: key, ascending: sort === key ? !ascending : key === "name" || key === "type" || key === "default" };
    if (view === "home") display.change(next);
    else setLocalOrder(next);
  };
  const arrow = (key: SortKey) => (key !== sort || key === "default" ? "" : ascending ? " ↑" : " ↓");
  const open = (d: DriveItem, details = false) => {
    if (trash) {
      toggle(d);
      return;
    }
    onOpen(
      d,
      all.filter((i) => i.kind !== "folder"),
      details,
    );
  };
  const actions = (d: DriveItem): MenuItem[] => {
    const folder = d.kind === "folder";
    const action = (label: string, act: Action, opts: Partial<MenuItem> = {}): MenuItem => ({ label, onSelect: () => onAction(act, [d]), ...opts });
    if (trash) return [...(d.readOnly ? [] : [action("Restore", "restore")]), action("Delete forever", "purge", { danger: true, separator: true })];
    const list: MenuItem[] = [{ label: folder ? "Open folder" : "Preview", onSelect: () => open(d) }];
    if (props.choose && !folder && d.versionId) list.unshift({ label: "Choose file", onSelect: () => props.choose?.(d) });
    if (!folder) list.push({ label: "File details and versions", onSelect: () => open(d, true) });
    if (view !== "home" && (d.folder || d.space)) list.push(action("Show file location", "location"));
    list.push({
      label: folder ? "Download as ZIP" : "Download",
      href: folder ? zipUrl(d.id) : client.driveContentUrl(d.id, { version: d.versionId, download: true }),
    });
    if (!d.readOnly) list.push(action("Share", "share", { separator: true }));
    list.push(action("Copy link", "link"), action(d.starred ? "Remove from starred" : "Add to starred", d.starred ? "unstar" : "star"));
    if (folder) list.push(action("Folder color…", "color"));
    if (view === "recent") list.push(action("Remove from recent", "forget"));
    if (!d.readOnly) {
      list.push(action("Rename", "rename", { separator: true }));
      if (!d.sharedSpace && (d.app === "drive" || d.space)) {
        const destinations = folders.filter((f) => f.id !== d.id && f.id !== d.folder && f.space === d.space).slice(0, 6);
        list.push(
          destinations.length && view === "home"
            ? {
                label: "Move to",
                items: [
                  ...destinations.map((f) => ({ label: f.name, onSelect: () => onAction("move", [d], f) })),
                  action("Another folder…", "move", { separator: true }),
                ],
              }
            : action("Move to…", "move"),
        );
      }
    }
    list.push(action("Make a copy…", "copy"));
    if (!d.readOnly) list.push(action("Move to trash", "trash", { separator: true, danger: true }));
    return list;
  };
  const choose = (e: MouseEvent, d: DriveItem) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey) toggle(d, e.shiftKey);
    else open(d);
  };
  const row = (d: DriveItem) => {
    const isFolder = d.kind === "folder";
    const marked = selected.has(d.id);
    const isDraft = d.id === NEW_FOLDER;
    const writing = editing === d.id;
    const canDrop = isFolder && !trash && !writing && !d.readOnly;
    const date = d.trashedAt ?? (view === "recent" ? d.openedAt : undefined) ?? d.updatedAt;
    const title = (d.starred ? "Unstar " : "Star ") + d.name;
    return (
      <li
        key={d.id}
        className="files-entry"
        data-kind={format(d).kind}
        data-selected={marked}
        data-target={over === d.id}
        data-editing={writing}
        draggable={!trash && !writing && !d.readOnly && !busy}
        onContextMenu={(e) => {
          if (writing || (e.target as Element).closest("[role=menu]")) return;
          e.preventDefault();
          e.currentTarget.querySelector<HTMLButtonElement>(".files-more")?.click();
        }}
        onDragStart={(e) => {
          if ((e.target as Element).closest("[role=menu]")) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData(dragType, JSON.stringify(marked ? chosen.map((s) => s.id) : [d.id]));
        }}
        onDragEnd={() => {
          setOver(undefined);
          props.onDragEnd();
        }}
        onDragOver={(e) => {
          if (!canDrop || !(e.dataTransfer.types.includes(dragType) || e.dataTransfer.types.includes("Files"))) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = e.dataTransfer.types.includes(dragType) ? "move" : "copy";
          setOver(d.id);
          props.onDragEnd();
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(undefined);
        }}
        onDrop={(e) => {
          if (!canDrop) return;
          e.preventDefault();
          e.stopPropagation();
          setOver(undefined);
          props.onDragEnd();
          if (e.dataTransfer.types.includes("Files")) {
            props.onDropFiles(e.dataTransfer, d);
            return;
          }
          try {
            const ids: unknown = JSON.parse(e.dataTransfer.getData(dragType));
            if (!Array.isArray(ids) || ids.length > selectionMax || ids.includes(d.id)) return;
            const from = shown.filter((s) => ids.includes(s.id) && !s.readOnly);
            if (from.length && from.length === ids.length) {
              onAction("move", from, d);
              clear();
            }
          } catch {
            /* Ignore foreign drag payloads. */
          }
        }}
        onClick={(e) => {
          if (writing || (e.target as Element).closest("button,input,label,a,[role=menu]")) return;
          toggle(d, e.shiftKey);
        }}
        onDoubleClick={(e) => {
          if (writing || (e.target as Element).closest("button,input,label,a,[role=menu]")) return;
          open(d);
        }}
      >
        <label className="files-check">
          {!isDraft && (
            <input
              type="checkbox"
              checked={marked}
              aria-label={"Select " + d.name}
              onClick={(e) => {
                if (e.shiftKey) {
                  e.preventDefault();
                  toggle(d, true);
                }
              }}
              onChange={(e) => {
                if (!(e.nativeEvent as globalThis.MouseEvent).shiftKey) toggle(d);
              }}
            />
          )}
        </label>
        {writing ? (
          <div className="files-renaming">
            <NameEdit d={d} icon={isFolder ? Folder : Book} onDone={(name) => onName(d, name)} />
          </div>
        ) : (
          <button
            type="button"
            className="files-name-cell"
            data-item={d.id}
            title={d.name}
            aria-label={d.name}
            onClick={(e) => choose(e, d)}
            onKeyDown={(e) => {
              if (e.key === "F2" && !d.readOnly && !trash) {
                e.preventDefault();
                onAction("rename", [d]);
              }
              if ((e.key === "Delete" || (e.metaKey && e.key === "Backspace")) && !d.readOnly && !trash) {
                e.preventDefault();
                if (marked && canWrite) batch("trash");
                else if (!marked) onAction("trash", [d]);
              }
            }}
          >
            <span className="files-emblem">
              <Tile key={d.versionId} d={d} large={layout === "grid" && !isFolder} />
            </span>
            <span className="files-filename">
              <span dir="auto">{d.name}</span>
              <small>
                {format(d).label} · {stamp(date)}
                {d.readOnly ? " · View only" : ""}
              </small>
            </span>
            {d.readOnly && <span className="files-view-only">View only</span>}
          </button>
        )}
        {!isDraft && (
          <>
            <div className="files-person">{view === "apps" ? appName(d.app) : <Author d={d} />}</div>
            <span className="files-date" title={new Date(date).toLocaleString()}>
              {stamp(date)}
            </span>
            <span className="files-bytes tabular">{d.sizeBytes === null ? "—" : displayBytes(d.sizeBytes)}</span>
            <div className="files-entry-actions">
              {!trash && (
                <button
                  aria-label={title}
                  title={title}
                  className="files-glyph files-star"
                  data-on={!!d.starred}
                  disabled={busy}
                  onClick={() => onAction(d.starred ? "unstar" : "star", [d])}
                >
                  <Star size={16} variant={d.starred ? "solid" : undefined} />
                </button>
              )}
              <Options beside items={actions(d)} label={"Actions for " + d.name}>
                …
              </Options>
            </div>
          </>
        )}
      </li>
    );
  };
  return (
    <section
      className="files-browser"
      aria-label="File browser"
      data-layout={layout}
      onKeyDown={(e) => {
        if ((e.target as Element).closest("input:not([type=checkbox]),select,textarea,[role=menu],dialog")) return;
        if (e.key === "Escape" && anyone) {
          e.preventDefault();
          clear();
        }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
          e.preventDefault();
          selectAll();
        }
        if (e.key === "Delete" && anyone && canWrite && !trash && !e.defaultPrevented) {
          e.preventDefault();
          batch("trash");
        }
      }}
    >
      <div className="files-tools">
        {anyone ? (
          <div className="files-bulk">
            <button className="files-glyph" aria-label="Clear selection" onClick={clear}>
              ×
            </button>
            <span>{chosen.length} selected</span>
            {!trash && (
              <>
                {props.choose && chosen.length === 1 && chosen[0]?.versionId && (
                  <Button size="sm" variant="primary" onClick={() => props.choose?.(chosen[0]!)}>
                    Choose file
                  </Button>
                )}
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => batch(chosen.every((d) => d.starred) ? "unstar" : "star")}>
                  {chosen.every((d) => d.starred) ? "Unstar" : "Star"}
                </Button>
                {chosen.length === 1 && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => batch("copy")}>
                    Copy
                  </Button>
                )}
                {canWrite && sameSpace && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => batch("move")}>
                    Move
                  </Button>
                )}
                {chosen.length === 1 && canWrite && (
                  <Button variant="ghost" size="sm" onClick={() => batch("share")}>
                    Share
                  </Button>
                )}
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => batch("download")}>
                  Download
                </Button>
              </>
            )}
            {canWrite && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => batch(trash ? "restore" : "trash")}>
                {trash ? "Restore" : "Move to trash"}
              </Button>
            )}
            {trash && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => batch("purge")}>
                Delete forever
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="files-filters">
              <Filter label="Type" value={kind} options={kindChoices} onChange={setKind} />
              {(!props.personal || authors.length > 1 || author) && (
                <Filter
                  label="Added by"
                  value={author}
                  options={[{ value: "", label: "Added by" }, ...authors.map((a) => ({ value: a, label: a }))]}
                  onChange={setAuthor}
                />
              )}
              <Filter
                label={trash ? "Trashed" : "Modified"}
                value={days}
                options={trash ? [{ value: "", label: "Trashed" }, ...timeFilters.slice(1)] : timeFilters}
                onChange={setDays}
              />
              {(products.length > 1 || product) && (
                <Filter
                  label="Product"
                  value={product}
                  onChange={setProduct}
                  options={[{ value: "", label: "Product" }, ...products.map((value) => ({ value, label: appName(value) }))]}
                />
              )}
              {filtered && (
                <button className="files-link" onClick={clearFilters}>
                  Clear
                </button>
              )}
            </div>
            <div className="files-mode">
              <Options
                label="Sort files"
                items={Object.entries(sortLabels).map(([key, label]) => ({
                  label: label + arrow(key as SortKey),
                  checked: key === sort,
                  onSelect: () => order(key as SortKey),
                }))}
                buttonClass="files-sort"
              >
                {sort === "default" ? "Sort" : sortLabels[sort] + arrow(sort)}
              </Options>
              <div className="files-toggle" role="group" aria-label="Layout">
                <button aria-pressed={layout === "list"} onClick={() => display.change({ layout: "list" })}>
                  List
                </button>
                <button aria-pressed={layout === "grid"} onClick={() => display.change({ layout: "grid" })}>
                  Grid
                </button>
              </div>
            </div>
          </>
        )}
      </div>
      {warning && (
        <p role="status" className="files-notice">
          {warning}
        </p>
      )}
      {rows.length > 0 ? (
        <>
          <div className="files-columns">
            <label className="files-check">
              <input
                type="checkbox"
                aria-label="Select all"
                checked={everyone}
                onChange={selectAll}
                ref={(el) => {
                  if (el) el.indeterminate = anyone && !everyone;
                }}
              />
            </label>
            {layout === "list" ? (
              <button className="files-name-heading" onClick={() => order("name")}>
                Name{arrow("name")}
              </button>
            ) : (
              <button className="files-select-label" onClick={selectAll}>
                {everyone ? "Clear selection" : "Select all"}
              </button>
            )}
            <span className="files-person">{view === "apps" ? "Product" : "Added by"}</span>
            <button className="files-date" onClick={() => order("updated")}>
              {trash ? "Trashed" : view === "recent" && sort === "default" ? "Last opened" : "Modified"}
              {arrow("updated")}
            </button>
            <button className="files-bytes" onClick={() => order("size")}>
              File size{arrow("size")}
            </button>
          </div>
          {grouped ? (
            <>
              <h3 className="files-grid-title">Folders</h3>
              <ul aria-label="Folders" className="files-entries files-folders">
                {folderRows.map(row)}
              </ul>
              <h3 className="files-grid-title">Files</h3>
              <ul aria-label="Files" className="files-entries">
                {fileRows.map(row)}
              </ul>
            </>
          ) : (
            <ul className="files-entries">{rows.map(row)}</ul>
          )}
          <div className="files-count">
            <span>
              {all.length.toLocaleString()} {all.length === 1 ? "item" : "items"}
              {props.more ? " loaded" : ""}
            </span>
          </div>
        </>
      ) : filtered ? (
        <div className="files-empty">
          <h2>No matches{props.more ? " on this page" : ""}</h2>
          <Button onClick={clearFilters}>Clear filters</Button>
        </div>
      ) : (
        props.empty
      )}
    </section>
  );
}
