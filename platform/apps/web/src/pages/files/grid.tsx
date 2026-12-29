import { useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui";
import { useFileMatchLocation, useFileReview } from "../../lib/file-review";
import { viewRows, type SheetView } from "./sheet-view";
import { FilterRows, SelectCells } from "./sheet-dialogs";
import { useSheetSelection } from "./sheet-selection";
import "./sheet-view.css";
import { SheetFind, SortRows } from "./sheet-tools";
import { type CellPosition, cellLimit, columnLabel, columnLimit, readDelimited, rowLimit, type Worksheet } from "./table";

const rowsPerPage = 75;
const columnsPerPage = 24;
const empty = (length: number) => Array.from({ length }, () => "");
const bound = (n: number, count: number) => Math.max(0, Math.min(n, count - 1));

/** Worksheet preview or CSV editor. DOM size stays bounded even on wide exports. */
export function SheetGrid({
  sheets,
  allowCopy = false,
  onChange,
  action,
}: {
  action?: React.ReactNode | ((sheet: Worksheet) => React.ReactNode);
  sheets: Worksheet[];
  allowCopy?: boolean;
  onChange?: (rows: string[][]) => void;
}) {
  const [tab, setTab] = useState(0);
  const [page, setPage] = useState(0);
  const [block, setBlock] = useState(0);
  const [current, setCurrent] = useState<[number, number]>([0, 0]);
  const [error, setError] = useState("");
  const area = useRef<HTMLDivElement>(null);
  const review = useFileReview();
  const match = useFileMatchLocation();
  const [finding, find] = useState(false);
  const [found, mark] = useState<CellPosition>();
  const [sorting, sort] = useState(false);
  const [undo, setUndo] = useState<{ before: string[][]; after: string[][] }>();
  const sheet = sheets[tab]!;
  const source = sheet.rows;
  const [view, changeView] = useState<SheetView>();
  const [filtering, filter] = useState(false);
  const [picking, pick] = useState(false);
  const order = useMemo(() => viewRows(source, view), [source, view]);
  const rows = useMemo(() => (view ? order.map((i) => source[i]!) : source), [source, view, order]);
  const columns = useMemo(() => source.reduce((n, row) => Math.max(n, row.length), 1), [source]);
  const pages = Math.max(1, Math.ceil(rows.length / rowsPerPage));
  const blocks = Math.max(1, Math.ceil(columns / columnsPerPage));
  const start = bound(page, pages) * rowsPerPage;
  const left = bound(block, blocks) * columnsPerPage;
  const cols = Array.from({ length: Math.min(columns - left, columnsPerPage) }, (_, i) => left + i);
  const row = bound(current[0], rows.length);
  const col = bound(current[1], columns);
  const moveFocus = useRef(false);
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    const target = area.current?.querySelector<HTMLElement>('[data-cell="' + row + "-" + col + '"]');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current, tab, page, block, row, col]);
  const focus = (y: number, x: number) => {
    moveFocus.current = true;
    setPage(Math.floor(y / rowsPerPage));
    setBlock(Math.floor(x / columnsPerPage));
    setCurrent([y, x]);
  };
  const selection = useSheetSelection({ rows, order, row, col, width: columns, allowCopy, focus });
  const clear = selection.clear;
  const applyView = (next?: SheetView) => {
    clear();
    mark(undefined);
    filter(false);
    changeView(next);
    setCurrent([0, col]);
    setPage(0);
    area.current?.scrollTo(0, 0);
    find(false);
  };
  const activeRow = order[row] ?? row;
  const reveal = useCallback(
    (cell: CellPosition) => {
      changeView(undefined);
      clear();
      setTab(cell.tab);
      setPage(Math.floor(cell.row / rowsPerPage));
      setBlock(Math.floor(cell.column / columnsPerPage));
      setCurrent([cell.row, cell.column]);
      mark(cell);
    },
    [clear],
  );
  // Wait for the matching sheet and row group to be committed. The
  // browser can run a frame before a lazy worksheet finishes rendering.
  useLayoutEffect(() => {
    if (!found || found.tab !== tab) return;
    area.current?.querySelector("[data-highlight=true]")?.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
  }, [found, tab]);
  const openFind = () => {
    find(true);
    area.current?.parentElement?.querySelector<HTMLInputElement>(".files-sheet-find input")?.select();
  };
  useEffect(() => {
    const sheet = !review?.target && match?.kind === "worksheet" ? match : undefined;
    if (sheet) {
      if (!sheets[sheet.number - 1]) {
        setError("The matching sheet is outside this preview.");
        return;
      }
      clear();
      changeView(undefined);
      setTab(sheet.number - 1);
      setPage(0);
      setBlock(0);
    }
    const cell = review?.target?.cell ?? (sheet?.cell ? { tab: sheet.number - 1, ...sheet.cell } : undefined);
    if (!cell) return;
    const target = sheets[cell.tab];
    if (!target || cell.row >= target.rows.length || cell.column >= target.rows.reduce((n, r) => Math.max(n, r.length), 1)) {
      setError("The marked cell is outside this preview.");
      return;
    }
    reveal(cell);
  }, [review?.target, reveal, match]);
  useEffect(() => {
    const dialog = area.current?.closest("dialog");
    const shortcut = (e: KeyboardEvent) => {
      if (!dialog || !(e.target instanceof Element) || e.target.closest("dialog") !== dialog || e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        openFind();
      }
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);
  const write = (y: number, x: number, values: string[][]) => {
    const height = Math.max(rows.length, y + values.length);
    const width = values.reduce((n, r) => Math.max(n, x + r.length), columns);
    if (width > columnLimit || height > rowLimit || height * width > cellLimit) {
      setError("This edit would exceed the sheet size limit.");
      return;
    }
    const next = rows.slice();
    while (next.length < height) next.push(empty(width));
    for (const [i, valuesRow] of values.entries()) {
      const target = next[y + i]!.slice();
      while (target.length < x + valuesRow.length) target.push("");
      for (const [j, value] of valuesRow.entries()) target[x + j] = value;
      next[y + i] = target;
    }
    setError("");
    setUndo(undefined);
    onChange?.(next);
    return true;
  };
  const navigate = (y: number, x: number) => {
    if (!rows.length) return;
    focus(bound(y, rows.length), bound(x, columns));
  };
  return (
    <div className="files-reader">
      <div className="files-reader-tools">
        {sheets.length > 1 && (
          <select
            aria-label="Worksheet"
            value={tab}
            onChange={(e) => {
              clear();
              changeView(undefined);
              setTab(Number(e.target.value));
              setPage(0);
              setBlock(0);
              setCurrent([0, 0]);
              mark(undefined);
              find(false);
              area.current?.scrollTo(0, 0);
            }}
          >
            {sheets.map((s, i) => (
              <option value={i} key={i}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <span className="tabular">
          {rows.length.toLocaleString()} {rows.length === 1 ? "row" : "rows"} × {columns.toLocaleString()}{" "}
          {columns === 1 ? "column" : "columns"}
        </span>
        <Button size="sm" variant="ghost" aria-pressed={finding} title="Find in workbook (Ctrl/⌘ + F)" onClick={openFind}>
          Find
        </Button>
        {!onChange && !!source.length && (
          <>
            <Button size="sm" variant="ghost" aria-pressed={!!view} onClick={() => filter(true)}>
              Filter and sort
            </Button>
            <Button size="sm" variant="ghost" disabled={!rows.length} onClick={() => pick(true)}>
              Select cells
            </Button>
          </>
        )}
        {onChange && (
          <>
            <Button size="sm" disabled={rows.length < 2} onClick={() => sort(true)}>
              Sort rows…
            </Button>
            {undo?.after === rows && (
              <Button
                size="sm"
                onClick={() => {
                  onChange(undo.before);
                  setUndo(undefined);
                }}
              >
                Undo sort
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => {
                if (write(rows.length, 0, [empty(columns)])) focus(rows.length, 0);
              }}
            >
              + Row
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (
                  write(
                    0,
                    columns,
                    rows.map(() => [""]),
                  )
                )
                  focus(0, columns);
              }}
            >
              + Column
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={rows.length < 2}
              onClick={() => {
                onChange(rows.filter((_, i) => i !== row));
                focus(Math.min(rows.length - 2, row), col);
              }}
            >
              Remove row {row + 1}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={columns < 2}
              onClick={() => {
                onChange(rows.map((r) => r.filter((_, i) => i !== col)));
                focus(row, Math.min(columns - 2, col));
              }}
            >
              Remove {columnLabel(col)}
            </Button>
          </>
        )}
        {pages > 1 && (
          <div className="inline-flex items-center gap-2">
            <Button
              size="sm"
              disabled={!start}
              aria-label="Previous rows"
              onClick={() => {
                clear();
                if (!onChange) setCurrent([start - rowsPerPage, col]);
                setPage(page - 1);
                area.current?.scrollTo(0, 0);
              }}
            >
              ‹
            </Button>
            <span>
              Rows {start + 1}–{Math.min(rows.length, start + rowsPerPage)}
            </span>
            <Button
              size="sm"
              disabled={page + 1 >= pages}
              aria-label="Next rows"
              onClick={() => {
                clear();
                if (!onChange) setCurrent([start + rowsPerPage, col]);
                setPage(page + 1);
                area.current?.scrollTo(0, 0);
              }}
            >
              ›
            </Button>
          </div>
        )}
        {blocks > 1 && (
          <select
            aria-label="Columns"
            value={block}
            onChange={(e) => {
              clear();
              if (!onChange) setCurrent([row, Number(e.target.value) * columnsPerPage]);
              setBlock(Number(e.target.value));
              area.current?.scrollTo(0, 0);
            }}
          >
            {Array.from({ length: blocks }, (_, i) => (
              <option value={i} key={i}>
                {columnLabel(i * columnsPerPage)}–{columnLabel(Math.min((i + 1) * columnsPerPage, columns) - 1)}
              </option>
            ))}
          </select>
        )}
        {review?.canComment && !onChange && !!rows.length && (
          <Button size="sm" onClick={() => review.comment({ cell: { tab, row: activeRow, column: col } })}>
            Comment on {columnLabel(col)}
            {activeRow + 1}
          </Button>
        )}
        {typeof action === "function" ? action(sheet) : action}
      </div>
      {filtering && (
        <FilterRows initial={view} rows={source} column={col} columns={columns} close={() => filter(false)} apply={applyView} />
      )}
      {picking && (
        <SelectCells
          current={selection.name}
          filtered={!!view}
          order={order}
          width={columns}
          total={source.length}
          select={(from, to) => {
            pick(false);
            selection.select(from, to);
          }}
          close={() => pick(false)}
        />
      )}
      {view && (
        <div className="files-sheet-view">
          <span role="status">
            Preview only · {rows.length} of {source.length} rows
            {view.order ? " · " + columnLabel(view.order.column) + (view.order.ascending ? " ascending" : " descending") : ""}
            {view.rules.length ? " · " + view.rules.length + (view.rules.length === 1 ? " condition" : " conditions") : ""}
          </span>
          <Button size="sm" variant="ghost" onClick={() => applyView()}>
            Clear view
          </Button>
        </div>
      )}
      {view && finding && <p className="files-sheet-advice">Find searches all sheets. Showing a result clears this view.</p>}
      {finding && (
        <SheetFind
          sheets={sheets}
          tab={tab}
          columns={columns}
          reveal={reveal}
          close={() => {
            find(false);
            mark(undefined);
          }}
        />
      )}
      {sorting && onChange && (
        <SortRows
          rows={rows}
          columns={columns}
          initial={col}
          close={() => sort(false)}
          apply={(after) => {
            setUndo({ before: rows, after });
            onChange(after);
            sort(false);
          }}
        />
      )}
      {sheet.truncated && (
        <p className="files-warning">Only part of this sheet fits in the preview. Download the original to see all cells.</p>
      )}
      {error && (
        <p className="files-warning" role="alert">
          {error}
        </p>
      )}
      {view && rows.length === (view.header ? 1 : 0) && (
        <p className="files-sheet-advice">No matching rows. Change the filters or clear this view.</p>
      )}
      <div
        ref={area}
        className="files-reader-body files-grid-body"
        tabIndex={onChange ? undefined : 0}
        aria-label="Worksheet grid"
        role="region"
        data-range={selection.active}
        onKeyDown={
          onChange
            ? undefined
            : (e) => {
                if (e.key === "Escape" && selection.active) {
                  e.preventDefault();
                  e.stopPropagation();
                  clear();
                } else if (
                  !e.altKey &&
                  (e.ctrlKey || e.metaKey) &&
                  e.key.toLowerCase() === "c" &&
                  selection.active &&
                  allowCopy &&
                  typeof navigator.clipboard?.writeText === "function"
                ) {
                  e.preventDefault();
                  selection.copy();
                } else if (!e.altKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && rows.length) {
                  e.preventDefault();
                  selection.select([0, 0], [rows.length - 1, columns - 1]);
                }
              }
        }
      >
        <table className="files-sheet" aria-label={sheet.name}>
          <thead>
            <tr>
              <th scope="col" />
              {cols.map((x) => (
                <th key={x} scope="col">
                  {columnLabel(x)}
                  {view?.header && start > 0 && (
                    <span className="files-sheet-header" title={source[0]?.[x]}>
                      {source[0]?.[x]}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + rowsPerPage).map((r, i) => {
              const y = start + i,
                original = order[y]!;
              return (
                <tr key={y}>
                  <th scope="row">{original + 1}</th>
                  {cols.map((x) => {
                    const value = r[x] ?? "";
                    const name = columnLabel(x) + (original + 1);
                    return (
                      <td
                        key={x}
                        {...(!onChange ? selection.pointer(y, x) : {})}
                        data-selected={selection.selected(y, x)}
                        tabIndex={!onChange ? (row === y && col === x ? 0 : -1) : undefined}
                        data-cell={!onChange ? y + "-" + x : undefined}
                        onFocus={onChange ? undefined : () => setCurrent([y, x])}
                        onKeyDown={
                          onChange
                            ? undefined
                            : (e) => {
                                if (e.altKey || e.metaKey || e.ctrlKey) return;
                                const delta: Record<string, [number, number]> = {
                                  ArrowLeft: [0, -1],
                                  ArrowRight: [0, 1],
                                  ArrowUp: [-1, 0],
                                  ArrowDown: [1, 0],
                                };
                                const move = delta[e.key];
                                if (move) {
                                  e.preventDefault();
                                  if (e.shiftKey) selection.extend(y + move[0], x + move[1]);
                                  else {
                                    clear();
                                    navigate(y + move[0], x + move[1]);
                                  }
                                } else if (e.key === "Enter" && review?.canComment) {
                                  e.preventDefault();
                                  review.comment({ cell: { tab, row: original, column: x } });
                                }
                              }
                        }
                        data-input={!!onChange}
                        data-highlight={found?.tab === tab && found.row === original && found.column === x}
                        title={value}
                      >
                        {onChange ? (
                          <textarea
                            rows={1}
                            aria-label={name}
                            data-cell={y + "-" + x}
                            value={value}
                            onChange={(e) => write(y, x, [[e.target.value]])}
                            onFocus={() => setCurrent([y, x])}
                            onPaste={(e) => {
                              const text = e.clipboardData.getData("text/plain");
                              if (!text.includes("\t") && !text.includes("\n")) return;
                              e.preventDefault();
                              const pasted = readDelimited(text.replace(/\r?\n$/, ""), true);
                              if (pasted.truncated || pasted.malformed)
                                setError("This range is too large or has broken quotes. Paste a smaller range.");
                              else write(y, x, pasted.rows);
                            }}
                            onKeyDown={(e) => {
                              if (e.altKey || e.nativeEvent.isComposing) return;
                              if (e.key === "Tab" && !e.ctrlKey && !e.metaKey) {
                                const next = y * columns + x + (e.shiftKey ? -1 : 1);
                                if (next >= 0 && next < rows.length * columns) {
                                  e.preventDefault();
                                  navigate(Math.floor(next / columns), next % columns);
                                }
                                return;
                              }
                              if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
                                e.preventDefault();
                                navigate(y + (e.key === "ArrowUp" || e.shiftKey ? -1 : 1), x);
                              }
                            }}
                          />
                        ) : (
                          <span>{value}</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!onChange && selection.info}
    </div>
  );
}
