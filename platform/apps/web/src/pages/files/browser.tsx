import { useState, type SyntheticEvent } from "react";
import { ContextMenu, DataTable, Dialog, Folder, TextField, WorkspaceButton, fileGlyph, type DataColumn } from "../../../.apollo/build/controls";
import type { DriveItem } from "../../client/types";
import { appName, relative } from "../../lib/format";
import { access } from "./list-columns";
import { labels } from "./appearance";
import { displayBytes, format } from "./formats";
import { NEW_FOLDER, validName } from "./actions/naming";
import { commands } from "./file-menu";
import { itemMenu } from "./browser/item-menu";
import { useSelectionFeedback } from "./browser/use-selection";
import { useBrowser, type BrowserProps } from "./browser/use-browser";
import { BrowserToolbar } from "./browser/toolbar";
import { SelectionReview } from "./selection-review";

export type { Action, View } from "./browser/model";
export { Tile } from "./browser/tile";
export { Options, Filter } from "./browser/filters";

function NameDialog({item, busy, onName}: { item:DriveItem; busy:boolean; onName:BrowserProps["onName"] }) {
  const [name, type] = useState(item.name);
  const adding = item.id === NEW_FOLDER;
  const cancel = () => { if (!busy) void onName(item,null); };
  return <Dialog open title={adding ? "New folder" : "Rename"} size="sm"
    onOpenChange={(visible) => { if (!visible) cancel(); }}
    footer={<>
      <WorkspaceButton variant="secondary" disabled={busy} onClick={cancel}>Cancel</WorkspaceButton>
      <WorkspaceButton form="edit-entry" type="submit" disabled={!validName(name.trim())} loading={busy}>
        {adding ? "Create" : "Rename"}
      </WorkspaceButton>
    </>}>
    <form id="edit-entry" onSubmit={(event) => {
      event.preventDefault();
      if (!busy && validName(name.trim())) void onName(item,name.trim());
    }}>
      <TextField label="Name" autoFocus autoComplete="off" value={name} maxLength={255}
        onFocus={(event) => event.target.select()} onChange={(event) => type(event.target.value)}/>
    </form>
  </Dialog>;
}

// The table sorts its own rows. Bind events through the stable id in its title
// slot, never a row index, display name or URL supplied by a file's owner.
export function Browser(props: BrowserProps) {
  const state = useBrowser(props);
  const {selection, listing:{shown}, trash, actions, picker} = state;
  const {ctx}=state.listing;
  const columns:DataColumn[]=[
    {key:"name",type:"title",label:"Name"},
    ...ctx.columns.map((key):DataColumn=>({
      key, label:key==="context"? (ctx.locations?"Location":ctx.products?"Product":"Added by")
        : key==="date"?ctx.time:labels[key],
      ...(key==="size"?{type:"number",format:displayBytes}:{}),
    }))
  ];
  const {review, clear, pick, chosen} = selection;
  const {announcement, selectionTools} = useSelectionFeedback(chosen.length);
  const byId = new Map(shown.map((item) => [item.id, item]));
  const target = (el: EventTarget | null) => {
    if (!(el instanceof Element)) return;
    const id = el.closest("tr")?.querySelector<HTMLElement>("[data-item]")?.dataset.item;
    return id ? byId.get(id) : undefined;
  };
  const editor = props.draft ?? (props.editing ? byId.get(props.editing) : undefined);
  const activate = (event: SyntheticEvent) => {
    const el = event.target;
    if (!(el instanceof Element) || el.closest('button, input, a, [role="checkbox"]')) return;
    const item = target(el);
    if (!item) return;
    if (trash) return actions.inspectHere(item);
    if (picker.singlePick && picker.canPick(item) && item.kind !== "folder") {
      picker.pickItem?.(item);
      return;
    }
    actions.open(item);
  };

  return <>
    <span className="sr-only" role="status" aria-live="polite">{announcement}</span>
    {review && <SelectionReview at={props.at} label={state.scopeDetails} loaded={shown} total={props.total}
      narrowOnly={!!props.choose || !!props.chooseFolder} close={selection.closeReview} reset={clear} pick={pick}/>}
    {editor && <NameDialog key={editor.id} item={editor} busy={props.busy} onName={props.onName}/>}
    <BrowserToolbar state={state} selectionTools={selectionTools} />
    {shown.length ? (
      <ContextMenu aria-label="File actions" items={(element) => {
        const item = target(element);
        return item ? commands("row", item.name, itemMenu(state,item)) : [];
      }}>
        <section ref={selection.root} aria-label="File browser" onClickCapture={activate}
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter") return;
            const active = event.currentTarget.querySelector("td[data-active]");
            const entry = target(active);
            if (!entry || event.target instanceof Element && event.target.closest("button, input, a")) return;
            event.preventDefault();
            event.stopPropagation();
            if (trash) actions.inspectHere(entry);
            else actions.open(entry);
          }}>
          <DataTable key={JSON.stringify([props.scopeLabel,ctx.columns,shown.map(item=>item.id)])} editable={false}
            title={props.scopeLabel} columns={columns}
            rows={shown.map((item) => ({
              id:item.id, name:item.name,
              logo:<span data-item={item.id}>{item.kind === "folder" ? <Folder size={16}/> : fileGlyph(item.name)}</span>,
              type:format(item).label,
              context:ctx.locations ? item.restrictedParent?"Shared item":(item.parentName ?? state.org.rootName(item))
                :ctx.products ? appName(item.app) : item.by.self?"Me":item.by.name??"—",
              space:item.restrictedParent?"Shared item":state.org.rootName(item),
              rights:access(item), opened:item.openedAt?relative(item.openedAt):"—",
              date:relative(trash ? item.trashedAt ?? item.updatedAt : ctx.time==="Last opened" ? item.openedAt ?? item.updatedAt : item.updatedAt),
              size:item.sizeBytes ?? "—",
            }))}
            onSelectionChange={(ids) => {
              const selected = new Set(picker.singlePick ? ids.slice(-1) : ids);
              pick(shown.filter((item) => selected.has(item.id)),false);
            }}/>
        </section>
      </ContextMenu>
    ) : props.controls.filtered ?
      <WorkspaceButton variant="secondary" onClick={props.controls.clear}>Clear filters</WorkspaceButton> : props.empty}
  </>;
}
