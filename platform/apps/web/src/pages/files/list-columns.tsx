import { RowAction } from "../../components/actions";
import type { CSSProperties } from "react";
import type { FilesColumn } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { appName, stamp } from "../../lib/format";
import { Author } from "./actions/author";
import { labels } from "./appearance";
import { format, displayBytes, type SortKey } from "./formats";
import { Place } from "./place";

const width: Record<FilesColumn, string> = {
  context: "minmax(104px,19%)",
  date: "minmax(132px,17%)",
  size: "minmax(77px,10%)",
  rights: "minmax(92px,13%)",
  type: "minmax(75px,10%)",
  space: "minmax(95px,15%)",
  opened: "minmax(132px,17%)",
};
export function columnStyle(columns: FilesColumn[]) {
  return Object.fromEntries(columns.map((c, i) => ["--files-field-" + (i + 1), width[c]])) as CSSProperties;
}
export type ColumnContext = {
  columns: FilesColumn[];
  locations: boolean;
  products: boolean;
  time: "Last opened" | "Modified" | "Trashed";
};
const sortable = { date: "updated", size: "size", type: "type" } as const;
export function ColumnTitles({
  ctx,
  arrow,
  order,
}: {
  ctx: ColumnContext;
  arrow: (key: SortKey) => string;
  order: (key: SortKey) => void;
}) {
  return ctx.columns.map((c, i) => {
    const title =
      c === "context" ? (ctx.locations ? "Location" : ctx.products ? "Product" : "Added by") : c === "date" ? ctx.time : labels[c];
    const key = c === "date" || c === "type" || c === "size" ? sortable[c] : undefined;
    return key && !(c === "date" && ctx.time === "Last opened") ? (
      <RowAction type="button" key={c} data-field={c} data-order={i + 1} onClick={() => order(key)}>
        {title}
        {arrow(key)}
      </RowAction>
    ) : (
      <span key={c} data-field={c} data-order={i + 1}>
        {title}
      </span>
    );
  });
}
export function access(d: DriveItem) {
  if (d.commentOnly) return "Commenter";
  if (d.readOnly) return "Viewer";
  if (d.libraryRole) return d.libraryRole[0]!.toUpperCase() + d.libraryRole.slice(1);
  return "Editor";
}
export function ItemColumns({
  d,
  ctx,
  rootName,
  date,
}: {
  d: DriveItem;
  ctx: ColumnContext;
  rootName: (d: DriveItem) => string;
  date: string;
}) {
  return ctx.columns.map((c, i) => {
    if (c === "context") {
      return (
        <div key={c} data-field={c} data-order={i + 1} className="files-person">
          {ctx.locations ? <Place d={d} inRow /> : ctx.products ? appName(d.app) : <Author d={d} compact />}
        </div>
      );
    }
    const iso = c === "date" ? date : c === "opened" ? d.openedAt : undefined;
    const content =
      c === "type"
        ? format(d).label
        : c === "space"
          ? d.restrictedParent
            ? "Shared item"
            : rootName(d)
          : c === "rights"
            ? access(d)
            : c === "size" && d.sizeBytes !== null
              ? displayBytes(d.sizeBytes)
              : iso
                ? stamp(iso)
                : "—";
    return (
      <span
        key={c}
        data-field={c}
        data-order={i + 1}
        className={c === "size" ? "tabular" : undefined}
        title={iso ? new Date(iso).toLocaleString() : content}
      >
        <bdi>{content}</bdi>
      </span>
    );
  });
}
