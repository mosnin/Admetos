import {PickerSelection} from "./picker-selection";
import {defaultAppearance} from "./appearance";
import {ColumnTitles,ItemColumns,columnStyle,type ColumnContext} from "./list-columns";
import {GridFormat,TextSample} from "./tiles";
import {textLocationLabel} from "./citation";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {useRowFocus,useTouchSelection} from "./row-controls";
import { useBoxSelection } from "./box-selection";
import { movable } from "./file-drag";
import {allowed,mayPurge} from "./team-rights";
import {useRestrictions} from "./delivery";
import {Exposure,useExposures} from "./security";
import {useOfflinePanel} from "./offline";
import { useOrganizer, Place, forGroups } from "./organization";
import { canUseFileKeys } from "./transfer-actions";
import { SymbolIcon } from "./symbol";
import type { BrowseControls } from "./browse";
import type { DriveAt, FilesView } from "../../client/port";
import {SelectionReview} from "./selection-review";
import type { DriveItem } from "../../client/types";
import { Menu } from "../../components/data";
import type { FileMenuItem as MenuItem } from "./menu-model";
import {linkPath} from "./attachments";
import {FileMenu} from "./file-menu";
import { Book, Calculator, Camera, Cube, Folder, Music, Star } from "../../components/icons";
import { Button } from "../../components/ui";
import { folderColor, type DisplaySettings } from "./display";
import { useClient } from "../../lib/data";
import { appName, stamp } from "../../lib/format";
import { NameEdit, NEW_FOLDER, recentFirst } from "./actions";
import { displayBytes, format, MiB, names, type SortKey } from "./formats";

function MatchExcerpt({text,query}:{text:string;query?:string}){
  const words=query?.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0,8);
  if(!words?.length)return text;
  return text.split(/([\p{L}\p{N}]+)/gu).map((part,i)=>i%2&&words.some(w=>part.toLowerCase().startsWith(w))?<mark key={i}>{part}</mark>:part);
}

export type View = FilesView | "trash" | "home";
export type Action =
  | "within"
  | "move"
  | "trash"
  | "restore"
  | "purge"
  | "cut"
  | "clipboard"
  | "ask"
  | "plan"
  | "shortcut"
  | "copy"
  | "rename"
  | "link"
  | "share"
  | "star"
  | "unstar"
  | "forget"
  | "download"
  | "location"
  | "color";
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

export function Tile({ d, large = false,iconsOnly=false }: { d: DriveItem; large?: boolean;iconsOnly?:boolean }) {
  const client = useClient();
  const { kind, label, reader } = format(d);
  const [failed, setFailed] = useState(false);
  useEffect(()=>setFailed(false),[d.id,d.versionId,d.thumbnail]);
  const Icon = icons[kind as keyof typeof icons];
  // A full page reduced to the size of a row can be entirely white.
  // Reserve those covers for cards. Skip the thumbnail request as well.
  if (!large && (kind === "document" || kind === "sheet" || kind === "slides"))
    return <GridFormat kind={kind} label={label} reader={reader} compact />;
  const image =
    !iconsOnly && !d.trashedAt && !failed && ((d.thumbnail && (large || kind === "image" || kind === "video")) ||
      (kind==="image" && d.sizeBytes != null && d.sizeBytes <= 3 * MiB && large && !!d.versionId));
  if (image){
    const picture = (
      <img
        className="files-thumb"
        data-type={kind}
        alt=""
        decoding="async"
        loading="lazy"
        onLoad={({currentTarget: img})=>{
          // Keep the whole frame for panoramas, tall scans and wide receipts.
          const ratio=img.naturalWidth/img.naturalHeight;
          img.toggleAttribute("data-fit",kind==="image"&&(ratio>=2 || ratio<0.85));
        }}
        onError={() => setFailed(true)}
        src={
          d.thumbnail
            ? "/api/drive/files/" + encodeURIComponent(d.id) + "/thumbnail" + (d.versionId ? "?v=" + encodeURIComponent(d.versionId) : "")
            : client.driveContentUrl(d.id, { version: d.versionId })
        }
      />
    );
    if (large && kind==="video")return <span className="files-video-still" aria-hidden="true">{picture}<span className="files-play"/></span>;
    return picture;
  }
  if (large && !d.trashedAt && !iconsOnly) {
    if (kind === "video" && !failed && d.mediaType?.startsWith("video/") && d.versionId && (d.sizeBytes ?? Infinity) <= 32 * MiB)
      return <VideoStill src={client.driveContentUrl(d.id, { version: d.versionId })} fallback={() => setFailed(true)} />;
    if (d.sample?.trim() && ["code", "document", "sheet", "pdf", "slides"].includes(kind)) return <TextSample reader={reader} text={d.sample} kind={kind} label={label} />;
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
  if(label!=="Sort files")return <FileMenu {...{children,label,items,align,beside,buttonClass}}/>;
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
          aria-label={label+" · "+items.find(i=>i.checked)?.label}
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
export function Filter({ label, value, onChange, options, heading }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Choice[];
  heading?: boolean;
}) {
  const text = options.find((o) => o.value === value)?.label ?? label;
  return (
    <label className={heading ? "files-space-trigger" : "files-select"} data-active={!!value} title={heading ? "Change space · " + text : undefined}>
      {heading ? <SymbolIcon name="down" size={18} /> : <span>{text}</span>}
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
  collection?: string;
  controls: BrowseControls;
  total?: number;
  at: DriveAt;
  scopeLabel:string;
  collecting: boolean;
  choose?: import("./picker").Choose;
  chooseFolder?: import("./picker").Choose;
  multiple?:boolean;
  pickerPlan?: import("./picker").PickerPlan;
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

/** Selection never crosses a location. A bulk action takes an explicit
 * snapshot of visible ids, even if a realtime refresh reorders them. */
export function Browser(props: Props) {
  const { items, view, draft, editing, display, onName, onOpen, onAction, busy } = props;
  const client = useClient();
  const org = useOrganizer();
  useEffect(() => org.drag.end, [org.drag.end]);
  const offline=useOfflinePanel();
  const trash = view === "trash" || props.controls.trashSearch;
  const restricted=useRestrictions(items,org.tick,trash);
  const pickItem = trash ? undefined : props.choose ?? props.chooseFolder;
  const picking = !!pickItem && !!props.pickerPlan;
  const singlePick = picking && !props.multiple;
  const appBlocked = (item: DriveItem) => !!restricted[item.id]?.denied.includes("apps");
  const canPick = (item: DriveItem) => picking && !appBlocked(item) && !!props.pickerPlan?.([item]).additions.length;
  const exposures=useExposures(items,org.tick,trash || !!props.choose || !!props.chooseFolder);
  const locations = view !== "home" && view !== "apps";
  const removeRefs = async (items: DriveItem[]) => {
    if (!props.collection) return;
    await org.update(
      "Removing from collection",
      () =>
        forGroups(items, (group) => client.files({ op: "bookmark", location: props.collection!, ids: group.map((i) => i.id), remove: true })),
      "Removed from collection. Originals kept.",
    );
  };
  const {
    chips: { kind, author, product, days, label, value: labelValue },
    change,
    clear: clearFilters,
    filtered,
    browse: { sort, ascending },
    order,
    authors,
  } = props.controls;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [review,showReview]=useState(false);
  const [frozen,freeze]=useState<DriveItem[]>();
  const checkedAt=useRef(org.tick);
  const typed = useRef({ time: 0, text: "" });
  const [focus, setFocus] = useState<string>();
  const anchor = useRef<string | null>(null);
  const rangeBase = useRef<Set<string> | undefined>(undefined);
  const [over, setOver] = useState<string>();
  const { layout } = display.current;
  const clear = () => {
    setSelected(new Set());
    freeze(undefined);
    anchor.current = null;
    rangeBase.current = undefined;
  };
  useEffect(() => {
    if (draft) clearFilters();
  }, [draft?.id]);
  useEffect(() => {
    clear();
  }, [kind, author, product, days, label, labelValue]);
  useEffect(()=>{
    if(frozen && checkedAt.current!==org.tick) clear();
  },[org.tick,frozen]);
  const all = items;
  const inspectHere=(d:DriveItem,preview=false)=>org.inspect(d,false,
    d.kind==="folder"||trash ? []:all.filter(item=>item.kind!=="folder"&&!item.trashedAt),
    preview?"preview":"");
  const inspected=org.details?.id;
  const previewing=!!inspected&&org.inspectorTab==="preview";
  useEffect(()=>{
    if(previewing)document.querySelector(".files-entry[data-inspected=true]")?.scrollIntoView({block:"nearest"});
  },[inspected,previewing]);
  const appearance=org.settings.appearance??defaultAppearance;
  const {columns,mixed}=appearance;
  const {iconsOnly}=org;
  const ctx:ColumnContext={columns,locations,products:view==="apps",time:trash?"Trashed":view==="recent"&&sort==="default"&&!columns.includes("opened")?"Last opened":"Modified"};
  const shown = [...all];
  if (!mixed && layout === "grid" && view!=="search") shown.sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder"));
  const rows = draft ? [draft, ...shown] : shown;
  const folderRows = rows.filter((d) => d.kind === "folder");
  const fileRows = rows.filter((d) => d.kind !== "folder");
  const grouped = !mixed && view!=="search" && layout === "grid" && folderRows.length > 0 && fileRows.length > 0;
  const loadedIds=new Set(shown.map(d=>d.id));
  const candidates=frozen?[...shown,...frozen.filter(d=>!loadedIds.has(d.id))]:shown;
  const chosen = candidates.filter((d) => selected.has(d.id));
  const [announcement, announce] = useState("");
  const lastCount = useRef(0);
  useEffect(() => {
    const count = chosen.length;
    if (lastCount.current === count) return;
    // Keep the live region mounted when the toolbar disappears. Let a range
    // extension finish before announcing the total over the focused item.
    const timer = window.setTimeout(() => {
      lastCount.current = count;
      announce(count ? "Selected " + count.toLocaleString() + (count === 1 ? " item" : " items") : "Selection cleared");
    }, 160);
    return () => window.clearTimeout(timer);
  }, [chosen.length]);
  const anyone = chosen.length > 0;
  const selectionTools = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tools = selectionTools.current;
    const panel = tools?.closest<HTMLElement>(".files-panel");
    if (!anyone || !tools || !panel) return;
    // On phones the selection actions are fixed. They wrap as actions,
    // orientation and text size change. Keep Undo above the whole group.
    const size = () => panel.style.setProperty("--files-action-height", tools.offsetHeight + "px");
    size();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(size);
    observer?.observe(tools);
    return () => {
      observer?.disconnect();
      panel.style.removeProperty("--files-action-height");
    };
  }, [anyone]);
  const canArrange = chosen.every((d) => allowed(d,"arrange"));
  const canRemove=chosen.every(d=>allowed(d,"remove"));
  const canShare=chosen.every(d=>allowed(d,"share"));
  const sameSpace = chosen.every(
    (d) => !d.sharedSpace && (d.space || d.app === "drive") && d.space === chosen[0]?.space && d.app === chosen[0]?.app,
  );
  const everyone = chosen.length > 0 && shown.every(d=>selected.has(d.id)) &&
    (!props.more || !!frozen && chosen.length===props.total);
  const select = (ids: string[]) => setSelected(new Set(ids));
  const toggle = (d: DriveItem, range = false) => {
    if (singlePick) {
      if (selected.has(d.id)) clear();
      else {
        select([d.id]);
        anchor.current = d.id;
      }
      return;
    }
    const from = shown.findIndex((row) => row.id === anchor.current);
    let next = new Set(chosen.map((s) => s.id));
    if (range && from >= 0) {
      // A shorter Shift range preserves independent picks and releases the tail.
      rangeBase.current ??= next;
      next = new Set(rangeBase.current);
      const until = shown.indexOf(d);
      for (const item of shown.slice(Math.min(from, until), Math.max(from, until) + 1)) next.add(item.id);
    } else {
      if (!next.delete(d.id)) next.add(d.id);
      anchor.current = d.id;
      rangeBase.current = undefined;
    }
    select([...next]);
  };
  const touch=useTouchSelection(toggle,anyone);
  const {root,tabStop}=useRowFocus(shown,focus);
  const startBox = useBoxSelection(shown, selected, singlePick || busy || !!editing || !!draft || review, (next, keep, edge) => {
    if (!next.size) return clear();
    if (!keep) freeze(undefined);
    anchor.current = edge ?? null;
    rangeBase.current = undefined;
    setSelected(next);
  });
  const pick = (entries:DriveItem[],fromServer:boolean)=>{
    showReview(false);
    anchor.current = null;
    rangeBase.current = undefined;
    checkedAt.current=org.tick;
    freeze(fromServer?entries:undefined);
    select(entries.map(d=>d.id));
  };
  const selectAll = () => {
    if (singlePick) return;
    if (everyone) return clear();
    if (props.more) showReview(true);
    else pick(shown,false);
  };
  const scopeDetails = [
    props.scopeLabel,
    kind && (names[kind as keyof typeof names]??kind),
    author && (authors.find(a=>a.value===author)?.label??author),
    product && appName(product),
    days && timeFilters.find(t=>t.value===days)?.label,
    label && [org.profile.labels.find(l=>l.id===label)?.name,labelValue].filter(Boolean).join(" / "),
  ].filter(Boolean).join(" · ");
  const selectHint = props.more?"Choose the "+shown.length+" loaded items or review all "+(props.total?.toLocaleString()??"")+" matches":"Select all "+shown.length+" items";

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
  const products = [...new Set(["drive", ...distinct(items, (d) => d.app), ...(product ? [product] : [])])];
  const arrow = (key: SortKey) => (key !== sort || key === "default" ? "" : ascending ? " ↑" : " ↓");
  const open = (d: DriveItem, details = false) => {
    if (trash) {
      toggle(d);
      return;
    }
    if (offline&&!offline.online&&offline.has(d.id)&&!details){offline.view(d.id);return;}
    if(previewing)org.inspect(undefined);
    onOpen(
      d,
      all.filter((i) => i.kind !== "folder"),
      details,
    );
  };
  const actions = (d: DriveItem): MenuItem[] => {
    const folder = d.kind === "folder";
    const action = (label: string, act: Action, opts: Partial<MenuItem> = {}): MenuItem => ({
      label,
      onSelect: () => onAction(act, [d]),
      ...opts,
    });
    if (trash)
      return mayPurge(d) ? [...(allowed(d,"remove")?[action("Restore", "restore")]:[]), action("Delete forever", "purge", { danger: true, separator: true })] : [{label:"View details",onSelect:()=>inspectHere(d)}];
    const list: MenuItem[] = [{ label: folder ? "Open folder" : "Preview", onSelect: () => open(d) }];
    if (org.workspaceId && !props.choose && !props.chooseFolder) {
      const href = folder
        ? "/files?" + new URLSearchParams({ workspace: org.workspaceId, folder: d.id, ...(d.space ? {space:d.space} : {}) })
        : linkPath({ workspace: org.workspaceId, id: d.id, version: d.versionId });
      list.push({ label: "Open in new tab", href, newTab: true });
    }
    if (props.chooseFolder && folder && canPick(d)) list.unshift({label:"Choose folder",onSelect:()=>props.chooseFolder?.(d)});
    if (props.choose && !folder && canPick(d)) list.unshift({ label: "Choose file", onSelect: () => props.choose?.(d) });
    list.push({ label: "View details", onSelect: () => inspectHere(d) });
    if(!folder&&d.versionId&&!props.choose&&!props.chooseFolder)
      list.push({label:"Preview beside list",onSelect:()=>inspectHere(d,true)});
    if (folder) list.push(action("Search in folder", "within"));
    if (picking) {
      if (view !== "home" && !d.restrictedParent && (d.folder || d.space)) list.push(action("Show file location", "location"));
      return list;
    }
    if(!folder && !props.choose && d.versionId && d.app==="drive")list.push(action("Ask about this file","ask"));
    if(!folder && !props.choose && !props.chooseFolder && d.versionId && d.app==="drive")list.push(action("Plan file actions…","plan"));
    if (!folder) list.push({ label: "File details and versions", onSelect: () => open(d, true) });
    if (view !== "home" && !d.restrictedParent && (d.folder || d.space)) list.push(action("Show file location", "location"));
    const blocked=restricted[d.id]?.denied??[];
    if(folder && offline && d.app==="drive" && !d.limited && !props.choose && !props.chooseFolder && !blocked.includes("offline"))
      list.push({label:"Make available offline",onSelect:()=>offline.batch([d])});
    if(folder&&!d.limited&&d.space&&!d.sharedSpace&&!props.choose&&!props.chooseFolder&&!blocked.includes("offline")){
      list.push({label:"Sync folder",onSelect:()=>org.syncFolder({root:d.id,name:d.name,space:d.space!})});
      if(!blocked.includes("external"))list.push({label:"Connect to computer",onSelect:()=>org.showDesktop({root:d.id,name:d.name})});
    }
    if(blocked.length)list.push({label:"View restrictions",onSelect:()=>folder?inspectHere(d):open(d,true)});
    if(!blocked.includes("download"))list.push(folder?action("Download as ZIP","download"):{label:"Download",href:client.driveContentUrl(d.id,{version:d.versionId,download:true})});
    if(!blocked.includes("offline")&&!folder && !props.choose && offline && d.versionId && d.app==="drive" && !d.limited)list.push({label:offline.has(d.id)?"Manage offline copy":"Make available offline",onSelect:()=>offline.open(offline.has(d.id)?undefined:d)});
    if (exposures[d.id]?.length && allowed(d,"share")) list.push(action("Manage external access","share"));
    if(!props.choose&&!props.chooseFolder&&org.canTransfer(d)&&!blocked.includes("share"))list.push({label:"Move to team library…",onSelect:()=>org.transfer(d)});
    if(!d.readOnly&&d.space==="private"&&!d.limited&&!d.sharedSpace&&!props.personal&&!props.choose&&!props.chooseFolder)list.push({label:"Hand over management",onSelect:()=>org.offer(d.id)});
    if (allowed(d,"share")) list.push(action("Share", "share", { separator: true }));
    list.push(action("Copy link", "link"), action(d.starred ? "Remove from starred" : "Add to starred", d.starred ? "unstar" : "star"));
    list.push({ label: "Add to collection", onSelect: () => org.select({ action: "collect", items: [d] }) });
    list.push(action("Add shortcut…", "shortcut"));
    if(!blocked.includes("copy"))list.push(action("Copy", "clipboard"));
    if(!folder&&d.versionId&&d.space&&(d.space==="private"||org.manager)&&!d.sharedSpace&&!d.limited&&!d.restrictedParent&&!d.readOnly
      &&!props.choose&&!props.chooseFolder&&!blocked.some(r=>r==="external"||r==="download"||r==="copy"))
      list.push({label:"Copy to another account…",onSelect:()=>org.accountCopies(d)});
    if (allowed(d,"arrange") && !d.sharedSpace && d.space) list.push(action("Cut", "cut"));
    if (props.collection) list.push({ label: "Remove from collection", onSelect: () => void removeRefs([d]) });
    if (org.profile.labels.length && !d.readOnly)
      list.push({ label: "Apply label", onSelect: () => org.select({ action: "label", items: [d] }) });
    if (folder) list.push(action("Folder color…", "color"));
    if (view === "recent") list.push(action("Remove from recent", "forget"));
    if (allowed(d,"arrange")) {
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
    if(!blocked.includes("copy"))list.push(action("Make a copy…", "copy"));
    if (allowed(d,"remove")) list.push(action("Move to trash", "trash", { separator: true, danger: true }));
    return list;
  };
  const choose = (e: MouseEvent, d: DriveItem) => {
    if(touch.click(e,d)){e.preventDefault();return}
    if (e.shiftKey || e.ctrlKey || e.metaKey) toggle(d, e.shiftKey);
    else if (previewing && e.detail===1 && !trash && d.kind!=="folder" && d.versionId)inspectHere(d,true);
    else open(d);
  };
  const row = (d: DriveItem) => {
    const isFolder = d.kind === "folder";
    const card = layout === "grid" && (!isFolder || (!grouped && fileRows.length > 0));
    const marked = selected.has(d.id);
    const isDraft = d.id === NEW_FOLDER;
    const writing = editing === d.id;
    const canDrop = isFolder && !trash && !picking && !writing && !d.readOnly;
    const receiver = canDrop && d.space && !d.sharedSpace && d.app === "drive"
      ? org.drag.target({ folder: d.id, space: d.space, name: d.name, parents: d.folder ? [d.folder] : [], limited: !!d.limited })
      : undefined;
    const date = d.trashedAt ?? (ctx.time==="Last opened" ? d.openedAt : undefined) ?? d.updatedAt;
    const title = (d.starred ? "Unstar " : "Star ") + d.name;
    return (
      <li
        key={d.id}
        className="files-entry"
        onFocusCapture={() => setFocus(d.id)}
        data-kind={format(d).kind}
        data-selected={marked}
        data-inspected={inspected===d.id}
        data-cut={org.commands.clip?.cut && org.commands.clip.items.some((f) => f.id === d.id)}
        data-target={over === d.id}
        data-editing={writing}
        draggable={!trash && !picking && !writing && !isDraft && movable(d) && !busy}
        onContextMenu={(e) => {
          if (writing || (e.target as Element).closest("[role=menu]")) return;
          e.preventDefault();
          if(touch.context(d))return;
          const trigger=e.currentTarget.querySelector<HTMLButtonElement>(".files-more");
          if(trigger){if(e.clientX||e.clientY)trigger.dataset.menuPoint=e.clientX+","+e.clientY;trigger.click()}
        }}
        onDragStart={(e) => {
          if ((e.target as Element).closest("[role=menu]")) {
            e.preventDefault();
            return;
          }
          const sources = marked ? chosen : [d];
          org.drag.begin(e, sources, !sources.some(item => restricted[item.id]?.denied.includes("copy")), clear);
        }}
        onDragEnd={() => {
          org.drag.end();
          setOver(undefined);
          props.onDragEnd();
        }}
        onDragOver={(e) => {
          if (!canDrop) return;
          if (!e.dataTransfer.types.includes("Files")) return receiver?.onDragOver(e);
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          setOver(d.id);
          props.onDragEnd();
        }}
        onDragLeave={(e) => {
          receiver?.onDragLeave(e);
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(undefined);
        }}
        onDrop={(e) => {
          if (!canDrop) return;
          if (!e.dataTransfer.types.includes("Files")) return receiver?.onDrop(e);
          e.preventDefault();
          e.stopPropagation();
          setOver(undefined);
          props.onDragEnd();
          props.onDropFiles(e.dataTransfer, d);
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
              tabIndex={-1}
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
        {layout==="grid"&&!isFolder&&!writing&&<GridFormat {...format(d)}/>}
        {writing ? (
          <div className="files-renaming">
            <NameEdit d={d} icon={isFolder ? Folder : Book} onDone={(name) => onName(d, name)} />
          </div>
        ) : (
          <div className="files-name-wrap">
            <span hidden id={"row-hint-"+d.id}>{format(d).label} · {stamp(date)}{d.sizeBytes!=null?" · "+displayBytes(d.sizeBytes):""}{d.commentOnly?" · Can comment":d.readOnly?" · View only":""}. Space to {marked?"deselect":"select"}, Shift F10 for actions.</span>
            <span className="files-emblem">
              <Tile key={d.versionId} d={d} large={card} iconsOnly={iconsOnly} />
            </span>
            <span className="files-filename">
                <button
                  type="button"
                  className="files-name-cell"
                  data-item={d.id}
                  onTouchStart={()=>touch.touched(d)}
                  onPointerDown={(e)=>touch.down(e,d)}
                  onPointerMove={touch.move}
                  onPointerUp={touch.cancel}
                  onPointerLeave={touch.cancel}
                  onPointerCancel={touch.cancel}
                  tabIndex={d.id===tabStop?0:-1}
                  aria-keyshortcuts="Space Enter Alt+Enter Shift+F10"
                  aria-pressed={marked}
                  aria-current={inspected===d.id?"true":undefined}
                  title={d.name}
                  dir="auto" aria-label={d.name}
                  aria-describedby={"row-hint-"+d.id+(exposures[d.id]?" access-"+d.id:"")}
                  onClick={(e) => choose(e, d)}
                  onKeyDown={(e) => {
                    touch.reset();
                    if(e.key.toLowerCase()==="p"&&e.altKey&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!props.choose&&!props.chooseFolder&&d.kind!=="folder"&&!trash&&d.versionId){
                      e.preventDefault();inspectHere(d,true);return;
                    }
                    if(e.key==="Enter"&&e.altKey&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey){e.preventDefault();inspectHere(d);return}
                    if (e.key === " " && !e.ctrlKey && !e.metaKey) {
                      e.preventDefault();
                      toggle(d, e.shiftKey);
                    }
                    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
                      e.preventDefault();
                      e.currentTarget.closest("li")?.querySelector<HTMLButtonElement>(".files-more")?.click();
                    }
                    if (e.key === "F2" && allowed(d,"arrange") && !trash && !picking) {
                      e.preventDefault();
                      onAction("rename", [d]);
                    }
                    if ((e.key === "Delete" || (e.metaKey && e.key === "Backspace")) && allowed(d,"remove") && !trash && !picking) {
                      e.preventDefault();
                      if (marked && canRemove) batch("trash");
                      else if (!marked) onAction("trash", [d]);
                    }
                  }}
                >
                   {d.name}</button>
              {d.limited==="root"&&<small className="files-limited-label">Limited</small>}
              {!!d.labels?.length && <em className="files-row-tags">{d.labels.map((l) => l.name + " · " + l.value).join("  /  ")}</em>}
              {!iconsOnly && (d.match || d.snippet) && (
                <em className="files-match" data-located={!!d.textLocation} dir="auto" title={d.snippet}>
                  {d.match && <span className="files-reason">{d.textLocation?<bdi>{textLocationLabel(d.textLocation)}</bdi>:d.match}{d.snippet?" · ":""}</span>}
                  {d.snippet&&<MatchExcerpt text={d.snippet} query={props.at.query}/>}
                </em>
              )}
              <small>
                {layout==="grid"&&!isFolder ? stamp(date)+(d.sizeBytes==null?"":" · "+displayBytes(d.sizeBytes)) : format(d).label+" · "+stamp(date)}
                {d.commentOnly ? " · Can comment" : d.readOnly ? " · View only" : ""}
              </small>
              {locations && (layout==="grid" || !columns.includes("context")) && <span className="files-auxiliary-location"><Place d={d} inRow /></span>}
            </span>
            {!!restricted[d.id]?.denied.length&&<span className="files-exposure" title="Some actions are restricted"><SymbolIcon name="lock" size={14}/></span>}
            <Exposure rows={exposures[d.id]} id={d.id}/>
            {offline?.has(d.id)&&<span className="files-saved-icon" title="Available offline in this tab"><SymbolIcon name="offline" size={15}/></span>}
            {d.readOnly && <span className="files-view-only">{d.commentOnly ? "Can comment" : "View only"}</span>}
          </div>
        )}
        {!isDraft && (
          <>
            {layout==="list" && <ItemColumns d={d} ctx={ctx} date={date} rootName={org.rootName}/>}
            <div className="files-entry-actions">
              {/* Compact folders have no separate toolbar track. Keep the whole
                  label clickable and offer these actions in the folder menu. */}
              {!trash && (layout === "list" || card) && (
                <div className="files-quick">
                  {!picking && allowed(d,"share") && (
                    <button tabIndex={-1} className="files-glyph" aria-label={"Share " + d.name} title="Share" onClick={() => onAction("share", [d])}>
                      <SymbolIcon name="person" size={16} />
                    </button>
                  )}
                  {!picking && <button tabIndex={-1} className="files-glyph" aria-label={"Copy link to " + d.name} title="Copy link" onClick={() => onAction("link", [d])}>
                    <SymbolIcon name="link" size={16} />
                  </button>}
                  <button tabIndex={-1} className="files-glyph" aria-label={"Inspect " + d.name} title="View details" onClick={() => inspectHere(d)}>
                    <SymbolIcon name="info" size={16} />
                  </button>
                </div>
              )}
              {!trash && (
                <button
                  tabIndex={-1}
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
      ref={root} tabIndex={-1}
      aria-label="File browser"
      onPointerDown={startBox}
      data-layout={layout}
      data-tools={trash ? "trash" : picking ? "pick" : "all"}
      style={columnStyle(columns)}
      onKeyDown={(e) => {
        if ((e.target as Element).closest("input:not([type=checkbox]),select,textarea,[role=menu],dialog")) return;
        const target = (e.target as Element).closest(".files-entry");
        if (!trash && !picking && canUseFileKeys(e.nativeEvent) && ["c", "x"].includes(e.key.toLowerCase()) && !e.shiftKey) {
          const focused = shown.find((item) => item.id === target?.querySelector(".files-name-cell")?.getAttribute("data-item"));
          const items = chosen.length ? chosen : focused ? [focused] : [];
          if (!items.length) return;
          e.preventDefault();
          const cut = e.key.toLowerCase() === "x";
          if (cut && items.some((d) => !allowed(d,"arrange") || !d.space || d.sharedSpace)) {
            org.commands.setError("Cut requires permission to move every item. You can copy this selection.");
            return;
          }
          onAction(cut ? "cut" : "clipboard", items);
          clear();
          return;
        }
        if (target && !e.altKey && !e.ctrlKey && !e.metaKey && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(".files-name-cell[data-item]"));
          const i = buttons.findIndex((el) => target.contains(el));
          const key = e.key;
          let next = -1;
          if (key === "Home") next = 0;
          else if (key === "End") next = buttons.length - 1;
          else if (key === "ArrowRight" || key === "ArrowLeft") next = i + (key === "ArrowRight" ? 1 : -1);
          else if (key === "ArrowDown" || key === "ArrowUp") {
            const step = key === "ArrowDown" ? 1 : -1;
            next = i + step;
            if (layout === "grid" && buttons[i]) {
              const { left, top } = target.getBoundingClientRect();
              let best = Infinity;
              for (let j = next; buttons[j]; j += step) {
                const r = buttons[j]!.closest("li")!.getBoundingClientRect();
                if ((r.top - top) * step < 2) continue;
                const delta = Math.abs(r.top - top) * 1000 + Math.abs(r.left - left);
                if (delta > best) break;
                best = delta;
                next = j;
              }
            }
          } else if (key.length === 1 && key.trim() && key !== "/" && key !== "?") {
            const t = performance.now();
            const prefix = (t - typed.current.time > 800 ? "" : typed.current.text) + key.toLocaleLowerCase();
            typed.current = { time: t, text: prefix };
            for (let k = 1; k <= buttons.length; k++) {
              const j = (i + k) % buttons.length;
              if (buttons[j]?.title.toLocaleLowerCase().startsWith(prefix)) {
                next = j;
                break;
              }
            }
          }
          if (i >= 0 && buttons[next]) {
            e.preventDefault();
            const el = buttons[next]!;
            el.focus();
            if (e.shiftKey && (key.startsWith("Arrow") || key==="Home" || key==="End")) {
              if (!shown.some((d) => d.id === anchor.current)) {
                anchor.current = buttons[i]!.dataset.item!;
                rangeBase.current = undefined;
              }
              const item = shown.find((row) => row.id === el.dataset.item);
              if (item) toggle(item, true);
            } else {
              anchor.current = el.dataset.item ?? null;
              rangeBase.current = undefined;
            }
          }
        }
        if (e.key === "Escape" && anyone) {
          e.preventDefault();
          clear();
        }
        if (!singlePick && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
          e.preventDefault();
          selectAll();
        }
        if (e.key === "Delete" && anyone && canRemove && !trash && !picking && !e.defaultPrevented) {
          e.preventDefault();
          batch("trash");
        }
      }}
    >
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
      {review&&<SelectionReview
        at={props.at} label={scopeDetails} loaded={shown} total={props.total}
        narrowOnly={!!props.choose||!!props.chooseFolder} close={()=>showReview(false)} reset={clear} pick={pick}
      />}
      <div ref={selectionTools} className="files-tools" data-active={anyone}>
        {anyone ? (
          <div className="files-bulk" data-picker={picking} role="group" aria-label="Selection actions">
            <button className="files-glyph" aria-label="Clear selection" onClick={clear}>
              ×
            </button>
            {picking && props.pickerPlan ? (
              <PickerSelection items={chosen} folder={!!props.chooseFolder} plan={props.pickerPlan}
                open={open} choose={pickItem} blocked={appBlocked}/>
            ) : (
              <>
                <span className="files-selected-count">{chosen.length} selected</span>
                {props.more && !everyone && (
                  <Button size="sm" loading={props.collecting} onClick={selectAll}>
                    Select all {props.total?.toLocaleString()}
                  </Button>
                )}
                {!trash && (
                  <>
                    <Button variant="ghost" className="files-selected-action files-selected-star" size="sm" disabled={busy} onClick={() => batch(chosen.every((d) => d.starred) ? "unstar" : "star")}>
                      <SymbolIcon name="star" size={18}/><span>{chosen.every((d) => d.starred) ? "Unstar" : "Star"}</span>
                    </Button>
                    <Options
                      label="Organize"
                      items={[
                        ...(!props.choose&&!props.chooseFolder&&chosen.length<=20 && chosen.every(d=>d.versionId&&d.app==="drive")?[{label:"Plan file actions…",onSelect:()=>batch("plan")}]:[]),
                        ...(!props.choose && chosen.length<=10 && chosen.every(d=>d.versionId&&d.app==="drive")?[{label:"Ask about selection",onSelect:()=>batch("ask")}]:[]),
                        ...(!props.choose && !props.chooseFolder && offline && chosen.some(d=>d.app==="drive"&&!d.limited&&!restricted[d.id]?.denied.includes("offline")) ? [{label:"Make available offline",onSelect:()=>offline.batch(chosen)}] : []),
                        { label: "Add to collection", onSelect: () => org.select({ action: "collect", items: chosen }) },
                        { label: "Add shortcut…", onSelect: () => batch("shortcut") },
                        ...(chosen.length<=250&&!chosen.some(i=>restricted[i.id]?.denied.includes("download"))?[{label:"Download options",onSelect:()=>org.commands.showDownload({ids:chosen.map(item=>item.id)})}]:[]),
                        ...(!chosen.some(i=>restricted[i.id]?.denied.includes("copy"))?[{ label: "Copy to clipboard", onSelect: () => batch("clipboard") }]:[]),
                        ...(chosen.length<=100&&chosen.every(item=>item.kind!=="folder")?[{label:"Restore by time",onSelect:()=>org.commands.showRestore(chosen.map(item=>item.id))}]:[]),
                        ...(sameSpace && canArrange ? [{ label: "Cut", onSelect: () => batch("cut") }] : []),
                        ...(props.collection ? [{ label: "Remove from collection", onSelect: () => void removeRefs(chosen) }] : []),
                        ...(org.profile.labels.length
                          ? [{ label: "Apply label", onSelect: () => org.select({ action: "label", items: chosen }) }]
                          : []),
                        ...(chosen.length === 1 ? [{ label: "View details", onSelect: () => inspectHere(chosen[0]!) }] : []),
                      ]}
                      buttonClass="files-sort"
                    >
                      Organize
                    </Options>
                    {chosen.length > 0 && (
                      <Button variant="ghost" className="files-selected-action" size="sm" disabled={busy||chosen.some(i=>restricted[i.id]?.denied.includes("copy"))} onClick={() => batch("copy")}>
                        <SymbolIcon name="copy" size={18}/><span>Copy</span>
                      </Button>
                    )}
                    {canArrange && sameSpace && (
                      <Button variant="ghost" className="files-selected-action" size="sm" disabled={busy} onClick={() => batch("move")}>
                        <SymbolIcon name="move" size={18}/><span>Move</span>
                      </Button>
                    )}
                    {(canShare && (chosen.length === 1 || !props.personal)) && (
                      <Button variant="ghost" className="files-selected-action" size="sm" onClick={() => batch("share")}>
                        <SymbolIcon name="person" size={18}/><span>Share</span>
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="files-selected-action" disabled={busy||chosen.some(i=>restricted[i.id]?.denied.includes("download"))} onClick={() => batch("download")}>
                      <SymbolIcon name="download" size={18}/><span>Download</span>
                    </Button>
                  </>
                )}
                {canRemove && (
                  <Button size="sm" className="files-selected-action" aria-label={trash?"Restore":"Move to trash"} variant="ghost" disabled={busy} onClick={() => batch(trash ? "restore" : "trash")}>
                    <SymbolIcon name={trash?"restore":"bin"} size={18}/><span>{trash ? "Restore" : <><span className="files-long-trash">Move to </span>trash</>}</span>
                  </Button>
                )}
                {trash && chosen.every(mayPurge) && (
                  <Button size="sm" className="files-selected-action" variant="ghost" disabled={busy} onClick={() => batch("purge")}>
                    <SymbolIcon name="bin" size={18}/><span>Delete forever</span>
                  </Button>
                )}
              </>
            )}
          </div>
        ) : (
          <>
            <div className="files-filters">
              <Filter label="Type" value={kind} options={kindChoices} onChange={(value) => change({ kind: value })} />
              {(!props.personal || authors.length > 1 || author) && (
                <Filter label="Added by" value={author} options={authors} onChange={(value) => change({ author: value })} />
              )}
              <Filter
                label={trash ? "Trashed" : "Modified"}
                value={days}
                options={trash ? [{ value: "", label: "Trashed" }, ...timeFilters.slice(1)] : timeFilters}
                onChange={(value) => change({ days: value })}
              />
              {!!org.profile.labels.length && (
                <Filter
                  label="Label"
                  value={label}
                  onChange={(label) => change({ label, value: "" })}
                  options={[{ value: "", label: "Label" }, ...org.profile.labels.map((l) => ({ value: l.id, label: l.name }))]}
                />
              )}
              {label && (
                <Filter
                  label="Label value"
                  value={labelValue}
                  onChange={(value) => change({ value })}
                  options={[
                    { value: "", label: "Any value" },
                    ...(org.profile.labels.find((l) => l.id === label)?.choices ?? []).map((value) => ({ value, label: value })),
                  ]}
                />
              )}
              {(products.length > 1 || product) && (
                <Filter
                  label="Product"
                  value={product}
                  onChange={(value) => change({ product: value })}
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
                  label: (view==="search"&&key==="default"?"Relevance":label) + arrow(key as SortKey),
                  checked: key === sort,
                  onSelect: () => order(key as SortKey),
                }))}
                buttonClass="files-sort"
              >
                {sort === "default" ? (view==="search"?"Relevance":"Sort") : sortLabels[sort] + arrow(sort)}
              </Options>
              <button className="files-glyph files-view-button" type="button" title="View options" aria-label="View options" aria-haspopup="dialog" onClick={()=>org.show("appearance")}>
                <SymbolIcon name="columns" size={17}/>
              </button>
              <div className="files-toggle" role="group" aria-label="Layout">
                <button aria-label="List" aria-pressed={layout === "list"} onClick={() => display.change({ layout: "list" })}>
                  <SymbolIcon name="list" size={16} />
                  List
                </button>
                <button aria-label="Grid" aria-pressed={layout === "grid"} onClick={() => display.change({ layout: "grid" })}>
                  <SymbolIcon name="grid" size={16} />
                  Grid
                </button>
              </div>
            </div>
          </>
        )}
      </div>
      {props.collecting && (
        <div className="files-notice" role="status">
          Loading items…
        </div>
      )}
      {rows.length > 0 ? (
        <>
          <div className="files-columns" data-single-picker={singlePick}>
            {singlePick ? <span aria-hidden /> : <label className="files-check">
              <input
                type="checkbox"
                aria-label="Select all"
                aria-description={selectHint}
                title={selectHint}
                checked={everyone}
                onChange={selectAll}
                ref={(el) => {
                  if (el) el.indeterminate = anyone && !everyone;
                }}
              />
            </label>}
            {layout === "list" ? (
              <button className="files-name-heading" onClick={() => order("name")}>
                Name{arrow("name")}
              </button>
            ) : singlePick ? null : (
              <button className="files-select-label" title={selectHint} onClick={selectAll}>
                {everyone ? "Clear selection" : "Select all"}
              </button>
            )}
            {layout==="list" && <ColumnTitles ctx={ctx} arrow={arrow} order={order}/>}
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
            <ul className={layout === "grid" && !fileRows.length ? "files-entries files-folders" : "files-entries"}>{rows.map(row)}</ul>
          )}
          <div className="files-count">
            <span>
              {all.length.toLocaleString()} {all.length === 1 ? "item" : "items"}
              {props.more ? " loaded of " + (props.total?.toLocaleString() ?? "more") : ""}
            </span>
          </div>
        </>
      ) : filtered ? (
        <div className="files-empty">
          <h2>No matches</h2>
          <Button onClick={clearFilters}>Clear filters</Button>
        </div>
      ) : (
        props.empty
      )}
    </section>
  );
}
