import { RowAction, IconAction } from "../../../components/actions";
import { Checkbox, DotsThree } from "../../../../.apollo/build/controls";
import type { DriveItem } from "../../../client/types";
import type { MouseEvent } from "react";
import { format, displayBytes } from "../formats";
import { allowed } from "../team-rights";
import { stamp } from "../../../lib/format";
import { ItemColumns } from "../list-columns";
import { Exposure } from "../security";
import { NEW_FOLDER } from "../actions/naming";
import { movable } from "../file-drag";
import { GridFormat } from "../tiles";
import { NameEdit } from "../actions/name-edit";
import { Folder, Book, Star } from "../../../components/icons";
import { Tile } from "./tile";
import { textLocationLabel } from "../citation";
import { Place } from "../place";
import { SymbolIcon } from "../symbol";
import { Options } from "./filters";
import type { BrowserState } from "./use-browser";
import { FileContext, prefersSheet } from "../file-menu";
import { itemMenu } from "./item-menu";

function MatchExcerpt({ text, query }: { text: string; query?: string }) {
  const words = query
    ?.toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.slice(0, 8);
  if (!words?.length) return text;
  return text
    .split(/([\p{L}\p{N}]+)/gu)
    .map((part, i) => (i % 2 && words.some((w) => part.toLowerCase().startsWith(w)) ? <mark key={i}>{part}</mark> : part));
}

export function FileEntry({ state, item: d }: { state: BrowserState; item: DriveItem }) {
  const {
    props,
    org,
    offline,
    trash,
    listing: { layout, grouped, fileRows, ctx },
    picker: { picking },
    interactions: { inspected, previewing, over, setOver },
    access: { restricted, exposures, canRemove },
    selection: { touch, toggle, selected, setFocus, chosen, clear, tabStop },
    actions: { open, inspectHere, batch },
  } = state;
  const { editing, busy, onName, onAction } = props;
  const { iconsOnly } = org;
  const { locations, columns } = ctx;
  const choose = (e: MouseEvent, d: DriveItem) => {
    if (touch.click(e, d)) {
      e.preventDefault();
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) toggle(d, e.shiftKey);
    else if (previewing && e.detail === 1 && !trash && d.kind !== "folder" && d.versionId) inspectHere(d, true);
    else open(d);
  };
  const isFolder = d.kind === "folder";
  const card = layout === "grid" && (!isFolder || (!grouped && fileRows.length > 0));
  const marked = selected.has(d.id);
  const isDraft = d.id === NEW_FOLDER;
  const writing = editing === d.id;
  const canDrop = isFolder && !trash && !picking && !writing && !d.readOnly;
  const receiver =
    canDrop && d.space && !d.sharedSpace && d.app === "drive"
      ? org.drag.target({ folder: d.id, space: d.space, name: d.name, parents: d.folder ? [d.folder] : [], limited: !!d.limited })
      : undefined;
  const date = d.trashedAt ?? (ctx.time === "Last opened" ? d.openedAt : undefined) ?? d.updatedAt;
  const title = (d.starred ? "Unstar " : "Star ") + d.name;
  const commands = isDraft || writing ? [] : itemMenu(state, d);
  const actionLabel = "Actions for " + d.name;
  return (
    <FileContext label={actionLabel} items={commands}>
    <li
      className="files-entry"
      onFocusCapture={() => setFocus(d.id)}
      data-kind={format(d).kind}
      data-selected={marked}
      data-inspected={inspected === d.id}
      data-cut={org.commands.clip?.cut && org.commands.clip.items.some((f) => f.id === d.id)}
      data-target={over === d.id}
      data-editing={writing}
      draggable={!trash && !picking && !writing && !isDraft && movable(d) && !busy}
      onContextMenu={(e) => {
        if (writing || (e.target as Element).closest("[role=menu]")) return;
        if (touch.context(d)) return e.preventDefault();
        if (prefersSheet()) {
          e.preventDefault();
          e.currentTarget.querySelector<HTMLButtonElement>(".files-more")?.click();
        }
      }}
      onDragStart={(e) => {
        if ((e.target as Element).closest("[role=menu]")) {
          e.preventDefault();
          return;
        }
        const sources = marked ? chosen : [d];
        org.drag.begin(e, sources, !sources.some((item) => restricted[item.id]?.denied.includes("copy")), clear);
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
      <div className="files-check">
        {!isDraft && (
          <Checkbox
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
      </div>
      {layout === "grid" && !isFolder && !writing && <GridFormat {...format(d)} />}
      {writing ? (
        <div className="files-renaming">
          <NameEdit d={d} icon={isFolder ? Folder : Book} onDone={(name) => onName(d, name)} />
        </div>
      ) : (
        <div className="files-name-wrap">
          <span hidden id={"row-hint-" + d.id}>
            {format(d).label} · {stamp(date)}
            {d.sizeBytes != null ? " · " + displayBytes(d.sizeBytes) : ""}
            {d.commentOnly ? " · Can comment" : d.readOnly ? " · View only" : ""}. Space to {marked ? "deselect" : "select"}, Shift F10
            for actions.
          </span>
          <span className="files-emblem">
            <Tile key={d.versionId} d={d} large={card} iconsOnly={iconsOnly} />
          </span>
          <span className="files-filename">
            <RowAction
              type="button"
              className="files-name-cell"
              data-item={d.id}
              onTouchStart={() => touch.touched(d)}
              onPointerDown={(e) => touch.down(e, d)}
              onPointerMove={touch.move}
              onPointerUp={touch.cancel}
              onPointerLeave={touch.cancel}
              onPointerCancel={touch.cancel}
              tabIndex={d.id === tabStop ? 0 : -1}
              aria-keyshortcuts="Space Enter Alt+Enter Shift+F10"
              aria-pressed={marked}
              aria-current={inspected === d.id ? "true" : undefined}
              title={d.name}
              dir="auto"
              aria-label={d.name}
              aria-describedby={"row-hint-" + d.id + (exposures[d.id] ? " access-" + d.id : "")}
              onClick={(e) => choose(e, d)}
              onKeyDown={(e) => {
                touch.reset();
                if (
                  e.key.toLowerCase() === "p" &&
                  e.altKey &&
                  !e.metaKey &&
                  !e.ctrlKey &&
                  !e.shiftKey &&
                  !props.choose &&
                  !props.chooseFolder &&
                  d.kind !== "folder" &&
                  !trash &&
                  d.versionId
                ) {
                  e.preventDefault();
                  inspectHere(d, true);
                  return;
                }
                if (e.key === "Enter" && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                  e.preventDefault();
                  inspectHere(d);
                  return;
                }
                if (e.key === " " && !e.ctrlKey && !e.metaKey) {
                  e.preventDefault();
                  toggle(d, e.shiftKey);
                }
                if (prefersSheet() && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
                  e.preventDefault();
                  e.currentTarget.closest("li")?.querySelector<HTMLButtonElement>(".files-more")?.click();
                }
                if (e.key === "F2" && allowed(d, "arrange") && !trash && !picking) {
                  e.preventDefault();
                  onAction("rename", [d]);
                }
                if ((e.key === "Delete" || (e.metaKey && e.key === "Backspace")) && allowed(d, "remove") && !trash && !picking) {
                  e.preventDefault();
                  if (marked && canRemove) batch("trash");
                  else if (!marked) onAction("trash", [d]);
                }
              }}
            >
              {d.name}
            </RowAction>
            {d.limited === "root" && <small className="files-limited-label">Limited</small>}
            {!!d.labels?.length && <em className="files-row-tags">{d.labels.map((l) => l.name + " · " + l.value).join("  /  ")}</em>}
            {!iconsOnly && (d.match || d.snippet) && (
              <em className="files-match" data-located={!!d.textLocation} dir="auto" title={d.snippet}>
                {d.match && (
                  <span className="files-reason">
                    {d.textLocation ? <bdi>{textLocationLabel(d.textLocation)}</bdi> : d.match}
                    {d.snippet ? " · " : ""}
                  </span>
                )}
                {d.snippet && <MatchExcerpt text={d.snippet} query={props.at.query} />}
              </em>
            )}
            <small>
              {layout === "grid" && !isFolder
                ? stamp(date) + (d.sizeBytes == null ? "" : " · " + displayBytes(d.sizeBytes))
                : format(d).label + " · " + stamp(date)}
              {d.commentOnly ? " · Can comment" : d.readOnly ? " · View only" : ""}
            </small>
            {locations && (layout === "grid" || !columns.includes("context")) && (
              <span className="files-auxiliary-location">
                <Place d={d} inRow />
              </span>
            )}
          </span>
          {!!restricted[d.id]?.denied.length && (
            <span className="files-exposure" title="Some actions are restricted">
              <SymbolIcon name="lock" size={14} />
            </span>
          )}
          <Exposure rows={exposures[d.id]} id={d.id} />
          {offline?.has(d.id) && (
            <span className="files-saved-icon" title="Available offline in this tab">
              <SymbolIcon name="offline" size={15} />
            </span>
          )}
          {d.readOnly && <span className="files-view-only">{d.commentOnly ? "Can comment" : "View only"}</span>}
        </div>
      )}
      {!isDraft && (
        <>
          {layout === "list" && <ItemColumns d={d} ctx={ctx} date={date} rootName={org.rootName} />}
          <div className="files-entry-actions">
            {/* Compact folders have no separate toolbar track. Keep the whole
                  label clickable and offer these actions in the folder menu. */}
            {!trash && (layout === "list" || card) && (
              <div className="files-quick">
                {!picking && allowed(d, "share") && (
                  <IconAction
                    tabIndex={-1}
                    className="files-glyph"
                    aria-label={"Share " + d.name}
                    title="Share"
                    onClick={() => onAction("share", [d])}
                  >
                    <SymbolIcon name="person" size={16} />
                  </IconAction>
                )}
                {!picking && (
                  <IconAction
                    tabIndex={-1}
                    className="files-glyph"
                    aria-label={"Copy link to " + d.name}
                    title="Copy link"
                    onClick={() => onAction("link", [d])}
                  >
                    <SymbolIcon name="link" size={16} />
                  </IconAction>
                )}
                <IconAction
                  tabIndex={-1}
                  className="files-glyph"
                  aria-label={"Inspect " + d.name}
                  title="View details"
                  onClick={() => inspectHere(d)}
                >
                  <SymbolIcon name="info" size={16} />
                </IconAction>
              </div>
            )}
            {!trash && (
              <IconAction
                tabIndex={-1}
                aria-label={title}
                title={title}
                className="files-glyph files-star"
                data-on={!!d.starred}
                disabled={busy}
                onClick={() => onAction(d.starred ? "unstar" : "star", [d])}
              >
                <Star size={16} data-filled={d.starred || undefined} />
              </IconAction>
            )}
            <Options beside items={commands} label={actionLabel}>
              <DotsThree size={18}/>
            </Options>
          </div>
        </>
      )}
    </li>
    </FileContext>
  );
}
