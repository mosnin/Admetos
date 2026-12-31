import { IconAction, InlineAction } from "../../../components/actions";
import { SegmentedControl } from "../../../../.apollo/build/controls";
import type { DriveItem } from "../../../client/types";
import { type SortKey, names } from "../formats";
import { mayPurge } from "../team-rights";
import { appName } from "../../../lib/format";
import { SymbolIcon } from "../symbol";
import { Options, Filter } from "./filters";
import { PickerSelection } from "../picker-selection";
import { Button } from "../../../components/ui";
import type { RefObject } from "react";
import { timeFilters, type BrowserState } from "./use-browser";

const sortLabels = { name: "Name", type: "File type", updated: "Modified", size: "File size", default: "Default order" };

const kindChoices = [{ value: "", label: "Type" }, ...Object.entries(names).map(([value, label]) => ({ value, label }))];

const distinct = (items: DriveItem[], read: (item: DriveItem) => string) => [...new Set(items.map(read))].sort();

export function BrowserToolbar({ state, selectionTools }: { state: BrowserState; selectionTools: RefObject<HTMLDivElement | null> }) {
  const {
    props,
    org,
    offline,
    trash,
    arrow,
    listing: { layout },
    access: { restricted, canRemove, canArrange, canShare, sameSpace },
    picker: { picking, pickItem, appBlocked },
    selection: { anyone, clear, chosen, everyone, selectAll },
    actions: { open, batch, inspectHere, removeRefs },
  } = state;
  const { busy, items, view, display } = props;
  const {
    chips: { kind, author, product, days, label, value: labelValue },
    change,
    clear: clearFilters,
    filtered,
    browse: { sort },
    order,
    authors,
  } = props.controls;
  const products = [...new Set(["drive", ...distinct(items, (d) => d.app), ...(product ? [product] : [])])];
  return (
    <div ref={selectionTools} className="files-tools" data-active={anyone}>
      {anyone ? (
        <div className="files-bulk" data-picker={picking} role="group" aria-label="Selection actions">
          <IconAction className="files-glyph" aria-label="Clear selection" onClick={clear}>
            ×
          </IconAction>
          {pickItem && props.pickerPlan ? (
            <PickerSelection
              items={chosen}
              folder={!!props.chooseFolder}
              plan={props.pickerPlan}
              open={open}
              choose={pickItem}
              blocked={appBlocked}
            />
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
                  <Button
                    variant="ghost"
                    className="files-selected-action files-selected-star"
                    size="sm"
                    disabled={busy}
                    onClick={() => batch(chosen.every((d) => d.starred) ? "unstar" : "star")}
                  >
                    <SymbolIcon name="star" size={18} />
                    <span>{chosen.every((d) => d.starred) ? "Unstar" : "Star"}</span>
                  </Button>
                  <Options
                    label="Organize"
                    items={[
                      ...(!props.choose &&
                      !props.chooseFolder &&
                      chosen.length <= 20 &&
                      chosen.every((d) => d.versionId && d.app === "drive")
                        ? [{ label: "Plan file actions…", onSelect: () => batch("plan") }]
                        : []),
                      ...(!props.choose && chosen.length <= 10 && chosen.every((d) => d.versionId && d.app === "drive")
                        ? [{ label: "Ask about selection", onSelect: () => batch("ask") }]
                        : []),
                      ...(!props.choose &&
                      !props.chooseFolder &&
                      offline &&
                      chosen.some((d) => d.app === "drive" && !d.limited && !restricted[d.id]?.denied.includes("offline"))
                        ? [{ label: "Make available offline", onSelect: () => offline.batch(chosen) }]
                        : []),
                      { label: "Add to collection", onSelect: () => org.select({ action: "collect", items: chosen }) },
                      { label: "Add shortcut…", onSelect: () => batch("shortcut") },
                      ...(chosen.length <= 250 && !chosen.some((i) => restricted[i.id]?.denied.includes("download"))
                        ? [
                            {
                              label: "Download options",
                              onSelect: () => org.commands.showDownload({ ids: chosen.map((item) => item.id) }),
                            },
                          ]
                        : []),
                      ...(!chosen.some((i) => restricted[i.id]?.denied.includes("copy"))
                        ? [{ label: "Copy to clipboard", onSelect: () => batch("clipboard") }]
                        : []),
                      ...(chosen.length <= 100 && chosen.every((item) => item.kind !== "folder")
                        ? [{ label: "Restore by time", onSelect: () => org.commands.showRestore(chosen.map((item) => item.id)) }]
                        : []),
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
                    <Button
                      variant="ghost"
                      className="files-selected-action"
                      size="sm"
                      disabled={busy || chosen.some((i) => restricted[i.id]?.denied.includes("copy"))}
                      onClick={() => batch("copy")}
                    >
                      <SymbolIcon name="copy" size={18} />
                      <span>Copy</span>
                    </Button>
                  )}
                  {canArrange && sameSpace && (
                    <Button variant="ghost" className="files-selected-action" size="sm" disabled={busy} onClick={() => batch("move")}>
                      <SymbolIcon name="move" size={18} />
                      <span>Move</span>
                    </Button>
                  )}
                  {canShare && (chosen.length === 1 || !props.personal) && (
                    <Button variant="ghost" className="files-selected-action" size="sm" onClick={() => batch("share")}>
                      <SymbolIcon name="person" size={18} />
                      <span>Share</span>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="files-selected-action"
                    disabled={busy || chosen.some((i) => restricted[i.id]?.denied.includes("download"))}
                    onClick={() => batch("download")}
                  >
                    <SymbolIcon name="download" size={18} />
                    <span>Download</span>
                  </Button>
                </>
              )}
              {canRemove && (
                <Button
                  size="sm"
                  className="files-selected-action"
                  aria-label={trash ? "Restore" : "Move to trash"}
                  variant="ghost"
                  disabled={busy}
                  onClick={() => batch(trash ? "restore" : "trash")}
                >
                  <SymbolIcon name={trash ? "restore" : "bin"} size={18} />
                  <span>
                    {trash ? (
                      "Restore"
                    ) : (
                      <>
                        <span className="files-long-trash">Move to </span>trash
                      </>
                    )}
                  </span>
                </Button>
              )}
              {trash && chosen.every(mayPurge) && (
                <Button size="sm" className="files-selected-action" variant="ghost" disabled={busy} onClick={() => batch("purge")}>
                  <SymbolIcon name="bin" size={18} />
                  <span>Delete forever</span>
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
              <InlineAction className="files-link" onClick={clearFilters}>
                Clear
              </InlineAction>
            )}
          </div>
          <div className="files-mode">
            <Options
              label="Sort files"
              items={Object.entries(sortLabels).map(([key, label]) => ({
                label: (view === "search" && key === "default" ? "Relevance" : label) + arrow(key as SortKey),
                checked: key === sort,
                onSelect: () => order(key as SortKey),
              }))}
              buttonClass="files-sort"
            >
              {sort === "default" ? (view === "search" ? "Relevance" : "Sort") : sortLabels[sort] + arrow(sort)}
            </Options>
            <IconAction
              className="files-glyph files-view-button"
              type="button"
              title="View options"
              aria-label="View options"
              aria-haspopup="dialog"
              onClick={() => org.show("appearance")}
            >
              <SymbolIcon name="columns" size={17} />
            </IconAction>
            <SegmentedControl<"list"|"grid"> className="files-view-control" size="sm" variant="tray"
              value={layout} aria-label="Layout" onChange={(next) => display.change({layout:next})}
              options={[
                {value:"list", ariaLabel:"List", icon:<SymbolIcon name="list" size={16}/>},
                {value:"grid", ariaLabel:"Grid", icon:<SymbolIcon name="grid" size={16}/>},
              ]}
            />
          </div>
        </>
      )}
    </div>
  );
}
