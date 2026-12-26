import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Button, inputCls, Modal } from "../../components/ui";
import { cellPosition, columnLabel, findCells, sortedRows, type Worksheet, type CellPosition } from "./table";

export function SheetFind({
  sheets,
  tab,
  columns,
  reveal,
  close,
}: {
  sheets: Worksheet[];
  tab: number;
  columns: number;
  reveal: (position: CellPosition) => void;
  close: () => void;
}) {
  const [text, setText] = useState("");
  const query = useDeferredValue(text);
  const [index, setIndex] = useState(0);
  const [address, setAddress] = useState("");
  const [missing, setMissing] = useState(false);
  const matches = useMemo(() => findCells(sheets, query), [sheets, query]);
  const at = matches.length ? index % matches.length : 0;
  const match = matches[at];
  const step = (delta: number) => {
    if (matches.length) setIndex((at + matches.length + delta) % matches.length);
  };
  useEffect(() => {
    if (match) reveal(match);
  }, [match, reveal]);
  return (
    <div
      className="files-reader-tools files-sheet-find"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <input
        aria-label="Find in workbook"
        placeholder="Find in workbook"
        autoFocus
        type="search"
        maxLength={256}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setIndex(0);
          setMissing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <span aria-live="polite" className="tabular">
        {query.trim() && (match ? at + 1 + " of " + matches.length + " · " + columnLabel(match.column) + (match.row + 1) : "No matches")}
      </span>
      <Button size="sm" aria-label="Previous match" disabled={!matches.length} onClick={() => step(-1)}>
        ‹
      </Button>
      <Button size="sm" aria-label="Next match" disabled={!matches.length} onClick={() => step(1)}>
        ›
      </Button>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const position = cellPosition(address, tab, sheets[tab]!.rows.length, columns);
          setMissing(!position);
          if (position) {
            setText("");
            reveal(position);
          }
        }}
      >
        <input
          aria-label="Cell address"
          placeholder="A1"
          maxLength={8}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={missing}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setMissing(false);
          }}
        />
        <Button type="submit" size="sm">
          Go to cell
        </Button>
      </form>
      {missing && <span role="alert">Cell outside this sheet</span>}
      <Button variant="ghost" size="sm" aria-label="Close find" onClick={close}>
        Close
      </Button>
    </div>
  );
}

export function SortRows({
  rows,
  columns,
  initial,
  apply,
  close,
}: {
  rows: string[][];
  columns: number;
  initial: number;
  apply: (rows: string[][]) => void;
  close: () => void;
}) {
  const [column, select] = useState(initial);
  const [ascending, direction] = useState(true);
  const [header, keepHeader] = useState(true);
  return (
    <Modal
      open
      title="Sort rows"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => apply(sortedRows(rows, column, header, ascending))}>
            Sort rows
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <p>Move whole rows together across every page of this sheet.</p>
        <label className="grid gap-1">
          Sort by column
          <select className={inputCls} value={column} onChange={(e) => select(+e.target.value)}>
            {Array.from({ length: columns }, (_, i) => (
              <option key={i} value={i}>
                {columnLabel(i)}
                {header && rows[0]?.[i] ? " · " + rows[0][i]!.slice(0, 42) : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          Order
          <select className={inputCls} value={ascending ? "asc" : "desc"} onChange={(e) => direction(e.target.value === "asc")}>
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={header} onChange={(e) => keepHeader(e.target.checked)} />
          Keep the first row as a header
        </label>
      </div>
    </Modal>
  );
}
