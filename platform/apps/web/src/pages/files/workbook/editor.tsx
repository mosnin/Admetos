import { RowAction } from "../../../components/actions";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Coeditor } from "@admetos/contracts";
import { StructuredEditor } from "../coedit/structure";
import { peerColor } from "../coedit/channel";
import { Button, InputField, Select } from "../../../components/ui";
import { NativeFrame, InvalidSource, type EditorProps } from "../native-editor";
import { columnLabel, delimitedText, readDelimited } from "../table";
import { SidePanel, Plot, type Panel } from "./analysis";
import { LocalEngine, offlineEngine } from "./engine";
import { output } from "./xlsx";
import {
  parseBook,
  BOOK_MIME,
  MAX_TABS,
  MAX_COLS,
  MAX_ROWS,
  MAX_CELLS,
  initial,
  displayInput,
  address,
  cellName,
  cell,
  emptySheet,
  formats,
  issues,
  literal,
  series,
  ruleError,
  colOf,
  rowOf,
  type Book,
  type Cell,
  type Sheet,
  type View,
} from "./model";
import "./workbook.css";

export default function Workbook(props: EditorProps) {
  const [start] = useState(() => {
    try {
      return initial(props.draft.book!, props.draft.recovery ? props.draft.text : undefined);
    } catch {
      return undefined;
    }
  });
  return start ? <WorkbookView {...props} start={start} /> : <InvalidSource close={props.onClose} />;
}
const limit = (v: number, n: number) => Math.max(0, Math.min(v, n - 1));
const first = { r: 0, c: 0 };
const ROWS = 60,
  COLS = 16;
const range = (len: number, start = 0) => Array.from({ length: len }, (_, i) => start + i);
const themes = { general: "General", number: "Number", currency: "Currency", percent: "Percent", date: "Date", integer: "Whole number" };
function WorkbookView(props: EditorProps & { start: Book }) {
  const [book, set] = useState(props.start),
    [tab, select] = useState(0);
  const [pos, focus] = useState(first),
    [end, extend] = useState(first);
  const [typing, edit] = useState(false),
    [jump, locate] = useState("");
  const [top, scroll] = useState(0),
    [left, slide] = useState(0);
  const [side, panel] = useState<Panel>();
  const [warning, warn] = useState(""),
    [failure, fail] = useState(""),
    [retry, tick] = useState(0);
  const [filter, query] = useState(""),
    [find, search] = useState(false);
  const [engine] = useState(() => props.offline ? offlineEngine(props.offline.manager) : new LocalEngine());
  const [answer, show] = useState<{ book: Book; view: View }>();
  const [history, stack] = useState<{ past: Book[]; future: Book[] }>({ past: [], future: [] });
  const last = useRef({ key: "", time: 0 });
  const table = useRef<HTMLDivElement>(null),
    formula = useRef<HTMLInputElement>(null),
    pending = useRef(false);
  const sheet = book.tabs[tab]!,
    reading = useMemo(() => answer?.view[tab] ?? {}, [answer, tab]);
  const { r, c } = pos;
  const key = address(r, c);
  const selected = cell(sheet, r, c);
  const current = book === answer?.book;
  const bad = useMemo(() => (answer?.book === book ? issues(book, answer.view) : []), [answer, book]);
  const dirty = props.start !== book || !!props.draft.imported;
  const ready = current && !failure && !bad.length;
  const serialize = useCallback(() => JSON.stringify(book), [book]);
  const offline = !!props.offline;
  useEffect(() => () => {
    if (!offline) engine.stop();
  }, [engine, offline]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      fail("");
      try {
        const { view } = await engine.evaluate(book);
        if (live) show({ book, view });
      } catch (e) {
        if (live) fail(e instanceof Error ? e.message : "Check the formulas.");
      }
    }, 130);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [engine, book, retry]);
  const rows = useMemo(() => {
    const all = range(sheet.rows),
      q = filter.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (row) =>
        row === 0 ||
        range(sheet.columns).some((col) => (reading[address(row, col)]?.text ?? cell(sheet, row, col).input).toLowerCase().includes(q)),
    );
  }, [sheet, reading, filter]);
  const visible = rows.slice(top, top + ROWS);
  const columns = range(Math.min(COLS, sheet.columns - left), left);
  const area = { r1: Math.min(r, end.r), r2: Math.max(r, end.r), c1: Math.min(c, end.c), c2: Math.max(c, end.c) };
  const multiple = r !== end.r || c !== end.c;
  const rangeLabel = cellName(r, c) + (multiple ? ":" + cellName(end.r, end.c) : "");
  const numbers = Object.entries(reading).flatMap(([k, v]) =>
    v.amount !== undefined && rowOf(k) >= area.r1 && rowOf(k) <= area.r2 && colOf(k) >= area.c1 && colOf(k) <= area.c2 ? [v.amount] : [],
  );
  const total = numbers.reduce((sum, n) => sum + n, 0);
  const reset = useCallback((to: number) => {
    select(to);
    focus(first);
    extend(first);
    scroll(0);
    slide(0);
    query("");
    edit(false);
    panel(undefined);
    warn("");
    locate("");
  }, []);
  const change = useCallback((value: Book, to?: number, group = "") => {
    const now = performance.now();
    const combine = !!group && group === last.current.key && now - last.current.time < 1200;
    last.current = { key: group, time: now };
    stack((h) => ({ past: combine ? h.past : [...h.past.slice(-39), book], future: [] }));
    set(value);
    warn("");
    if (to !== undefined) reset(to);
  }, [book, reset]);
  const travel = (forward: boolean) => {
    const dest = (forward ? history.future : history.past).at(-1);
    if (!dest) return;
    last.current.key = "";
    stack(
      forward
        ? { past: [...history.past, book], future: history.future.slice(0, -1) }
        : { past: history.past.slice(0, -1), future: [...history.future, book] },
    );
    if (!dest.tabs[tab] || dest.tabs[tab]!.rows <= r || dest.tabs[tab]!.columns <= c) reset(0);
    set(dest);
    edit(false);
    warn("");
  };
  const update = (patch: Partial<Sheet>, group = "") =>
    change({ ...book, tabs: book.tabs.map((s, i) => (i === tab ? { ...s, ...patch } : s)) }, undefined, group);
  const go = (y: number, x: number, force = true, turn = tab) => {
    const t = book.tabs[turn]!;
    const next = { r: limit(y, t.rows), c: limit(x, t.columns) };
    if (turn !== tab) {
      select(turn);
      panel(undefined);
    }
    const found = rows.indexOf(next.r);
    if (found < 0 || turn !== tab) query("");
    const index = turn !== tab || found < 0 ? next.r : found;
    scroll(Math.floor(index / ROWS) * ROWS);
    slide(Math.floor(next.c / COLS) * COLS);
    pending.current = force;
    focus(next);
    extend(next);
    locate("");
    edit(false);
  };
  useLayoutEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    const td = table.current?.querySelector<HTMLElement>('[data-key="' + key + '"]');
    td?.focus({ preventScroll: true });
    td?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pos, top, left, tab, filter, key]);
  const patch = (values: Partial<Cell> | null) => {
    if ((area.r2 - area.r1 + 1) * (area.c2 - area.c1 + 1) > MAX_CELLS) {
      warn("Select a smaller range.");
      return;
    }
    const cells = { ...sheet.cells };
    for (let y = area.r1; y <= area.r2; y++)
      for (let x = area.c1; x <= area.c2; x++) {
        const k = address(y, x);
        if (!values) delete cells[k];
        else cells[k] = { ...cell(sheet, y, x), ...values };
      }
    update({ cells });
  };
  const enter = (value: string) => {
    if (value.length > 8192) {
      warn("A cell holds up to 8,192 characters.");
      return;
    }
    update({ cells: { ...sheet.cells, [key]: { ...selected, input: value } } }, tab + "." + key);
  };
  const paste = (value: string) => {
    const parsed = readDelimited(value.replace(/\r?\n$/, ""), true);
    const width = Math.max(...parsed.rows.map((a) => a.length));
    const height = parsed.rows.length;
    if (
      parsed.rows.some((row) => row.some((t) => literal(t).length > 8192)) ||
      parsed.malformed ||
      parsed.truncated ||
      width + c > MAX_COLS ||
      height + r > MAX_ROWS ||
      width * height > MAX_CELLS
    ) {
      warn("Paste a smaller table with complete cells.");
      return;
    }
    const cells = { ...sheet.cells };
    for (const [i, row] of parsed.rows.entries())
      for (const [j, v] of row.entries()) {
        cells[address(i + r, j + c)] = { ...cell(sheet, r + i, c + j), input: literal(v) };
      }
    update({ cells, columns: Math.max(c + width, sheet.columns), rows: Math.max(r + height, sheet.rows) });
    extend({ r: r + height - 1, c: c + width - 1 });
  };
  const move = (e: KeyboardEvent, y: number, x: number, field = false) => {
    if (e.nativeEvent.isComposing) return;
    const ctrl = e.metaKey || e.ctrlKey;
    if (ctrl && e.key.toLowerCase() === "z" && !field) {
      e.preventDefault();
      travel(e.shiftKey);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      go(y, x);
      return;
    }
    if (field && e.key !== "Enter" && e.key !== "Tab") return;
    if (ctrl && e.key !== "Home" && e.key !== "End") return;
    const dy = (delta: number) => rows[limit(rows.indexOf(y) + delta, rows.length)] ?? 0;
    let a = y,
      b = x;
    switch (e.key) {
      case "Home":
        if (ctrl) a = 0;
        b = 0;
        break;
      case "End":
        if (ctrl) a = rows.at(-1) ?? 0;
        b = sheet.columns - 1;
        break;
      case "ArrowDown":
        a = dy(1);
        break;
      case "ArrowUp":
        a = dy(-1);
        break;
      case "ArrowRight":
        b++;
        break;
      case "ArrowLeft":
        b--;
        break;
      case "Tab": {
        const i = rows.indexOf(y) * sheet.columns + x + (e.shiftKey ? -1 : 1);
        if (i < 0 || i >= rows.length * sheet.columns) return;
        a = rows[Math.floor(i / sheet.columns)]!;
        b = i % sheet.columns;
        break;
      }
      case "F2":
      case "Enter":
        if (!field) {
          e.preventDefault();
          edit(true);
          return;
        }
        a = dy(e.shiftKey ? -1 : 1);
        break;
      case "Backspace":
      case "Delete":
        e.preventDefault();
        patch(null);
        return;
      default:
        if (e.key.length === 1 && !e.altKey && !ctrl) {
          e.preventDefault();
          enter(e.key);
          edit(true);
        }
        return;
    }
    e.preventDefault();
    if (!field && e.shiftKey && e.key.startsWith("Arrow")) {
      const row = limit(end.r + (a - y), sheet.rows),
        column = limit(end.c + (b - x), sheet.columns);
      extend({ r: row, c: column });
      return;
    }
    go(a, b);
  };
  const addSheet = () => {
    let n = book.tabs.length + 1;
    while (book.tabs.some((t) => t.name.toLowerCase() === "sheet" + n)) n++;
    change({ ...book, tabs: [...book.tabs, emptySheet("Sheet" + n)] }, book.tabs.length);
  };
  const rule = sheet.rules.find((v) => v.column === c && r !== 0 && v.kind === "list");
  const graph = sheet.chart;
  const graphInvalid = !!(
    current &&
    answer &&
    book.tabs.some((s, i) => {
      if (!s.chart) return false;
      const ps = series(s, answer.view[i]!, s.chart);
      return !ps.length || (s.chart.kind === "pie" && (!ps.some((p) => p.n > 0) || ps.some((p) => p.n < 0)));
    })
  );
  const [collaboration] = useState(() => new StructuredEditor(props.start, parseBook));
  const [peers, paint] = useState<Coeditor[]>([]);
  const [composing, compose] = useState(false);
  const cursors = new Map<string, string>();
  for (const p of peers) {
    const at = p.place;
    if (at?.kind === "workbook" && at.sheet === tab) cursors.set(address(at.row, at.column), peerColor(p.tab));
  }
  useLayoutEffect(() => {
    collaboration.observe(
      book,
      { kind: "workbook", sheet: tab, row: r, column: c },
      (value) => {
        stack({ past: [], future: [] });
        last.current.key = "";
        const t = value.tabs[tab];
        if (!t || t.name !== sheet.name || Math.max(end.r, r) >= t.rows || Math.max(end.c, c) >= t.columns) reset(0);
        if (t && top >= t.rows) scroll(0);
        if (t && left >= t.columns) slide(0);
        set(value);
      },
      paint,
      composing ? "Finish composing this value to sync it." : undefined,
    );
  }, [collaboration, book, tab, r, c, sheet.name, end.r, end.c, reset, top, left, paint, composing]);
  const build = async () => output(book, await engine.evaluate(book, true));
  return (
    <NativeFrame
      {...props}
      collaboration={collaboration}
      label="Workbook"
      extension=".xlsx"
      mime={BOOK_MIME}
      serialize={serialize}
      dirty={dirty}
      ready={ready && !graphInvalid}
      renderFile={build}
    >
      {() => (
        <div className="book" onCompositionStart={() => compose(true)} onCompositionEnd={() => compose(false)}>
          {props.draft.imported && (
            <p className="files-notice">
              Analysis copy · Uses displayed values from one sheet. Original formulas, charts and formatting stay in the source. Saves as a
              separate Excel workbook.
            </p>
          )}
          <div className="book-tools" aria-label="Workbook tools" role="toolbar">
            <Button size="sm" variant="ghost" disabled={!history.past.length} onClick={() => travel(false)}>
              Undo
            </Button>
            <Button size="sm" variant="ghost" disabled={!history.future.length} onClick={() => travel(true)}>
              Redo
            </Button>
            <span className="book-line" />
            {(["bold", "italic", "underline"] as const).map((k, i) => (
              <RowAction
                key={k}
                className={"book-style book-" + k}
                title={k}
                aria-label={k}
                aria-pressed={!!selected[k]}
                onClick={() => patch({ [k]: !selected[k] })}
              >
                {["B", "I", "U"][i]}
              </RowAction>
            ))}
            <label className="book-color">
              Text
              <InputField
                type="color"
                aria-label="Text color"
                value={selected.ink ?? "#243245"}
                onChange={(e) => patch({ ink: e.target.value })}
              />
            </label>
            <label className="book-color">
              Fill
              <InputField
                type="color"
                aria-label="Cell fill"
                value={selected.fill ?? "#ffffff"}
                onChange={(e) => patch({ fill: e.target.value })}
              />
            </label>
            <Select
              aria-label="Number format"
              value={selected.format ?? "general"}
              onValueChange={(nextValue) => patch({ format: nextValue as Cell["format"] })}
            >
              {Object.keys(formats).map((k) => (
                <option value={k} key={k}>
                  {themes[k as keyof typeof themes]}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Align"
              value={selected.align ?? ""}
              onValueChange={(nextValue) => patch({ align: (nextValue || undefined) as Cell["align"] })}
            >
              <option value="">Align</option>
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </Select>
            <span className="book-line" />
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={find}
              onClick={() => {
                search(!find);
                query("");
                scroll(0);
              }}
            >
              Filter
            </Button>
            {(["Validation", "Chart", "Pivot", "Sheets", "Help"] as const).map((k) => (
              <Button key={k} size="sm" variant="ghost" aria-pressed={k === side} onClick={() => panel(k === side ? undefined : k)}>
                {k}
              </Button>
            ))}
          </div>
          <div className="book-formula">
            <InputField
              aria-label="Go to cell"
              value={jump || rangeLabel}
              onFocus={(e) => e.target.select()}
              onChange={(e) => locate(e.target.value.toUpperCase())}
              onBlur={() => locate("")}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const match = /^([A-Z]{1,2})(\d+)$/.exec(jump);
                  if (!match) return;
                  const x = [...match[1]!].reduce((n, a) => n * 26 + a.charCodeAt(0) - 64, 0) - 1,
                    y = Number(match[2]) - 1;
                  if (y < 0 || y >= sheet.rows || x < 0 || x >= sheet.columns) warn("Add rows or columns to reach that cell.");
                  else go(y, x);
                }
              }}
            />
            <RowAction aria-label="Edit formula" title="Formula bar" onClick={() => formula.current?.focus()}>
              ƒx
            </RowAction>
            <InputField
              ref={formula}
              aria-label="Formula bar"
              placeholder="Enter a value or formula"
              value={selected.input}
              maxLength={8192}
              onChange={(e) => enter(e.target.value)}
              onKeyDown={(e) => move(e, r, c, true)}
            />
            {rule && (
              <Select aria-label="Choose from list" value={reading[key]?.text ?? ""} onValueChange={(nextValue) => enter(literal(nextValue))}>
                <option value="">Choose…</option>
                {rule.choices.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            )}
            {find && (
              <InputField
                type="search"
                className="book-filter"
                autoFocus
                aria-label="Filter rows"
                placeholder="Filter rows"
                value={filter}
                onChange={(e) => {
                  query(e.target.value);
                  scroll(0);
                  extend(pos);
                }}
              />
            )}
          </div>
          {(warning || failure || bad.length > 0 || graphInvalid) && (
            <div role="alert" className="book-error">
              {warning ||
                failure ||
                (bad.length ? bad.length + " cells need attention. " + bad[0]!.message : "Review or remove charts without usable data.")}
              {bad[0] && (
                <Button size="sm" onClick={() => go(bad[0]!.r, bad[0]!.c, true, bad[0]!.tab)}>
                  Go to {book.tabs[bad[0].tab]!.name + " " + cellName(bad[0].r, bad[0].c)}
                </Button>
              )}
              {failure && (
                <Button size="sm" onClick={() => tick(retry + 1)}>
                  Retry
                </Button>
              )}
              {warning && <RowAction onClick={() => warn("")}>Dismiss</RowAction>}
            </div>
          )}
          <div className="book-stage">
            <div ref={table} className="book-grid">
              <table role="grid" aria-label={sheet.name} aria-rowcount={sheet.rows + 1} aria-colcount={sheet.columns + 1}>
                <thead>
                  <tr>
                    <th scope="col" aria-label="Row number" />
                    {columns.map((x) => (
                      <th key={x} scope="col" data-active={x >= area.c1 && x <= area.c2}>
                        <RowAction
                          title={"Select column " + columnLabel(x)}
                          onClick={() => {
                            go(0, x, false);
                            extend({ r: sheet.rows - 1, c: x });
                          }}
                        >
                          {columnLabel(x)}
                          {sheet.rules.some((rule) => rule.column === x) ? " ▾" : ""}
                        </RowAction>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((y) => (
                    <tr key={y} data-pin={y === 0 && sheet.freeze}>
                      <th scope="row" data-active={y >= area.r1 && y <= area.r2}>
                        <RowAction
                          title={"Select row " + (y + 1)}
                          onClick={() => {
                            go(y, 0, false);
                            extend({ r: y, c: sheet.columns - 1 });
                          }}
                        >
                          {y + 1}
                        </RowAction>
                      </th>
                      {columns.map((x) => {
                        const id = address(y, x),
                          v = sheet.cells[id],
                          value = reading[id];
                        const active = r === y && c === x,
                          inside = y >= area.r1 && y <= area.r2 && x >= area.c1 && x <= area.c2;
                        const same = answer?.book.tabs[tab]?.cells[id]?.input === v?.input;
                        const visibleText = current || same ? (value?.text ?? "") : displayInput(v?.input ?? "");
                        const problem = ruleError(sheet, y, x, value);
                        return (
                          <td
                            key={x}
                            data-key={id}
                            data-coedit={cursors.has(id) || undefined}
                            aria-label={cellName(y, x)}
                            aria-selected={inside}
                            aria-invalid={!!problem || !!value?.error}
                            tabIndex={active ? 0 : -1}
                            data-active={active}
                            data-group={inside && multiple}
                            style={{
                              boxShadow: cursors.has(id) ? "inset 0 0 0 2px " + cursors.get(id) : undefined,
                              fontWeight: v?.bold ? 650 : undefined,
                              fontStyle: v?.italic ? "italic" : undefined,
                              textDecoration: v?.underline ? "underline" : undefined,
                              background: v?.fill,
                              color: v?.ink ?? (v?.fill ? "#17222e" : undefined),
                              textAlign: v?.align ?? (value?.amount !== undefined ? "right" : "left"),
                            }}
                            title={problem ?? v?.input}
                            onMouseDown={(e) => {
                              if (e.shiftKey) {
                                e.preventDefault();
                                extend({ r: y, c: x });
                              }
                            }}
                            onFocus={(e) => {
                              if (e.target === e.currentTarget && !active) go(y, x, false);
                            }}
                            onClick={(e) => {
                              if (e.shiftKey) {
                                extend({ r: y, c: x });
                                return;
                              }
                              if (e.target === e.currentTarget) {
                                go(y, x);
                              }
                            }}
                            onDoubleClick={() => edit(true)}
                            onKeyDown={(e) => {
                              if (e.target === e.currentTarget) move(e, y, x);
                            }}
                            onCopy={(e) => {
                              if (e.target !== e.currentTarget) return;
                              e.preventDefault();
                              if (!current) return;
                              const data = delimitedText(
                                range(area.r2 - area.r1 + 1, area.r1).map((a) =>
                                  range(area.c2 - area.c1 + 1, area.c1).map((b) => reading[address(a, b)]?.text ?? ""),
                                ),
                                { delimiter: "\t", newline: "\n", escapeFormulae: true },
                              );
                              e.clipboardData.setData("text/plain", data);
                            }}
                            onPaste={(e) => {
                              if (e.target === e.currentTarget) {
                                e.preventDefault();
                                paste(e.clipboardData.getData("text/plain"));
                              }
                            }}
                          >
                            {active && typing ? (
                              <InputField
                                autoFocus
                                aria-label={"Edit " + cellName(y, x)}
                                value={selected.input}
                                maxLength={8192}
                                onBlur={() => edit(false)}
                                onKeyDown={(e) => move(e, y, x, true)}
                                onChange={(e) => enter(e.target.value)}
                              />
                            ) : (
                              visibleText
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {side ? (
              <SidePanel
                key={side + tab}
                kind={side}
                book={book}
                tab={tab}
                read={reading}
                col={c}
                change={change}
                update={update}
                close={() => panel(undefined)}
              />
            ) : (
              graph && (
                <aside className="book-panel book-inline">
                  <Plot sheet={sheet} chart={graph} read={reading} />
                  <Button size="sm" onClick={() => panel("Chart")}>
                    Edit chart
                  </Button>
                </aside>
              )
            )}
          </div>
          <div className="book-foot">
            <div className="book-tabs">
              <RowAction aria-label="Add sheet" title="Add sheet" disabled={book.tabs.length >= MAX_TABS} onClick={addSheet}>
                +
              </RowAction>
              {book.tabs.map((t, i) => (
                <RowAction key={i} aria-pressed={tab === i} onClick={() => reset(i)}>
                  {t.name}
                </RowAction>
              ))}
            </div>
            <div className="book-readout" role="status">
              {!current
                ? failure
                  ? "Review formulas"
                  : "Calculating…"
                : multiple && numbers.length
                  ? "Sum " + total.toLocaleString() + " · Average " + (total / numbers.length).toLocaleString()
                  : "Calculated"}
            </div>
            <div className="book-size">
              {rows.length > ROWS && (
                <>
                  <RowAction disabled={!top} onClick={() => go(rows[Math.max(0, top - ROWS)]!, c)}>
                    ‹
                  </RowAction>
                  <span>
                    Rows {top + 1}–{Math.min(top + ROWS, rows.length)}
                  </span>
                  <RowAction disabled={top + ROWS >= rows.length} onClick={() => go(rows[top + ROWS]!, c)}>
                    ›
                  </RowAction>
                </>
              )}
              {sheet.columns > COLS && (
                <>
                  <RowAction disabled={!left} onClick={() => go(r, left - COLS)}>
                    ‹
                  </RowAction>
                  <span>
                    {columnLabel(left)}–{columnLabel(columns.at(-1)!)}
                  </span>
                  <RowAction disabled={left + COLS >= sheet.columns} onClick={() => go(r, left + COLS)}>
                    ›
                  </RowAction>
                </>
              )}
              <RowAction disabled={sheet.rows >= MAX_ROWS} onClick={() => update({ rows: Math.min(MAX_ROWS, sheet.rows + 60) })}>
                + Rows
              </RowAction>
              <RowAction disabled={sheet.columns >= MAX_COLS} onClick={() => update({ columns: Math.min(MAX_COLS, sheet.columns + 4) })}>
                + Columns
              </RowAction>
            </div>
          </div>
        </div>
      )}
    </NativeFrame>
  );
}
