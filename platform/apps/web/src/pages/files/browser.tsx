import { RowAction } from "../../components/actions";
import { Checkbox } from "../../../.apollo/build/controls";
import type { DriveItem } from "../../client/types";
import { columnStyle, ColumnTitles } from "./list-columns";
import { useSelectionFeedback } from "./browser/use-selection";
import { useBrowser, type BrowserProps } from "./browser/use-browser";
import { BrowserToolbar } from "./browser/toolbar";
import { FileEntry } from "./browser/entry";
import { SelectionReview } from "./selection-review";
import { Button } from "../../components/ui";

export type { Action, View } from "./browser/model";
export { Tile } from "./browser/tile";
export { Options, Filter } from "./browser/filters";

/** Keep a single keyboard focus region and one live region across list
 * and grid layouts. Draft rows never participate in bulk selection. */
export function Browser(props: BrowserProps) {
  const state = useBrowser(props);
  const {
    selection,
    keys,
    scopeDetails,
    selectHint,
    trash,
    picker: { picking, singlePick },
    arrow,
    listing: { layout, ctx, rows, folderRows, fileRows, shown, grouped },
  } = state;
  const { columns } = ctx;
  const { order, filtered, clear: clearFilters } = props.controls;
  const { root, startBox, review, clear, pick, anyone, everyone, selectAll } = selection;
  const { announcement, selectionTools } = useSelectionFeedback(selection.chosen.length);
  const row = (item: DriveItem) => <FileEntry key={item.id} state={state} item={item} />;
  return (
    <section
      className="files-browser"
      ref={root}
      tabIndex={-1}
      aria-label="File browser"
      onPointerDown={startBox}
      data-layout={layout}
      data-tools={trash ? "trash" : picking ? "pick" : "all"}
      style={columnStyle(columns)}
      onKeyDown={keys}
    >
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
      {review && (
        <SelectionReview
          at={props.at}
          label={scopeDetails}
          loaded={shown}
          total={props.total}
          narrowOnly={!!props.choose || !!props.chooseFolder}
          close={selection.closeReview}
          reset={clear}
          pick={pick}
        />
      )}
      <BrowserToolbar state={state} selectionTools={selectionTools} />
      {props.collecting && (
        <div className="files-notice" role="status">
          Loading items…
        </div>
      )}
      {rows.length > 0 ? (
        <>
          <div className="files-columns" data-single-picker={singlePick}>
            {singlePick ? (
              <span aria-hidden />
            ) : (
              <div className="files-check">
                <Checkbox
                  aria-label="Select all"
                  aria-description={selectHint}
                  title={selectHint}
                  checked={everyone}
                  onChange={selectAll}
                  indeterminate={anyone && !everyone}
                />
              </div>
            )}
            {layout === "list" ? (
              <RowAction className="files-name-heading" onClick={() => order("name")}>
                Name{arrow("name")}
              </RowAction>
            ) : singlePick ? null : (
              <RowAction className="files-select-label" title={selectHint} onClick={selectAll}>
                {everyone ? "Clear selection" : "Select all"}
              </RowAction>
            )}
            {layout === "list" && <ColumnTitles ctx={ctx} arrow={arrow} order={order} />}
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
              {props.items.length.toLocaleString()} {props.items.length === 1 ? "item" : "items"}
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
