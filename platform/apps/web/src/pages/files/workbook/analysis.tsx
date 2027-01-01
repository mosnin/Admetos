import { TrendChart, defaultPieColors } from "../../../../.apollo/build/trend";
import { DataTable } from "../../../../.apollo/build/controls";
import { RowAction } from "../../../components/actions";
import { useLayoutEffect, useRef, useState } from "react";
import { Button, CheckField, Input, Select } from "../../../components/ui";
import {
  columnTitle,
  dataRows,
  series,
  pivot,
  MAX_TABS,
  type Book,
  type Sheet,
  type View,
  type Pivot,
  type Chart,
  type Validation,
  parseBook,
} from "./model";

export type Panel = "Chart" | "Pivot" | "Validation" | "Sheets" | "Help";
const number = (n: number) =>
  Intl.NumberFormat(undefined, { maximumFractionDigits: 3, notation: Math.abs(n) >= 10000 ? "compact" : "standard" }).format(n);
// Preserve a workbook's pie series using Bklit's own slice tokens.
function Pie({values,title}:{values:number[];title:string}) {
  const paper=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{
    const canvas=paper.current;
    const ctx=canvas?.getContext("2d");
    if(!canvas || !ctx) return;
    const paint=()=>{
      const css=getComputedStyle(canvas);
      const total=values.reduce((a,b)=>a+b,0);
      ctx.clearRect(0,0,canvas.width,canvas.height);
      const radius=canvas.height/2;
      let angle=-Math.PI/2;
      values.forEach((value,i)=>{
        const end=angle+2*Math.PI*value/total;
        const variable=defaultPieColors[i%defaultPieColors.length]!.slice(4,-1);
        ctx.fillStyle=css.getPropertyValue(variable);
        ctx.beginPath();
        ctx.moveTo(radius,radius);
        ctx.arc(radius,radius,radius,angle,end);
        ctx.closePath();
        ctx.fill();
        angle=end;
      });
    };
    paint();
    const changes=new MutationObserver(paint);
    changes.observe(document.documentElement,{attributes:true,attributeFilter:["class"]});
    return ()=>changes.disconnect();
  },[values]);
  return <canvas width={384} height={384} className="max-w-full" role="img" aria-label={title} ref={paper}/>;
}

export function Plot({ sheet, read, chart }: { sheet: Sheet; read: View[number]; chart: Chart }) {
  const points = series(sheet, read, chart);
  if (!points.length) return <p>Choose a label and a numeric series. The first row supplies the headings.</p>;
  const values=points.map((point)=>point.n);
  const title=chart.title || "Chart";
  const pie=chart.kind==="pie";
  if(pie && (!values.some(value=>value>0) || values.some(value=>value<0))) return <p>Pie charts require nonnegative values and a positive total.</p>;
  return <figure>
    <figcaption>{title}</figcaption>
    {pie ? <Pie title={title} values={values}/> :
      <TrendChart label={title} variant={chart.kind==="column" ? "bar" : "line"}
        labels={points.map((p)=>p.label)} series={[{label:title,values}]} format={number}/>}
    <details>
      <summary>{points.length} values</summary>
      <DataTable editable={false} title={title} columns={[{key:"label",label:"Label"},{key:"value",label:"Value",type:"number",format:number}]}
        rows={points.map((p)=>({id:String(p.row),label:p.label,value:p.n}))}/>
    </details>
  </figure>;
}
const labelOf = (s: Sheet, c: number) => columnTitle(s, c);
export function SidePanel({
  kind,
  book,
  tab,
  read,
  col,
  change,
  update,
  close,
}: {
  kind: Panel;
  book: Book;
  tab: number;
  read: View[number];
  col: number;
  change: (value: Book, tab?: number) => void;
  update: (v: Partial<Sheet>) => void;
  close: () => void;
}) {
  const sheet = book.tabs[tab]!;
  const [error, fail] = useState("");
  const columns = Array.from({ length: sheet.columns }, (_, i) => (
    <option key={i} value={i}>
      {labelOf(sheet, i)}
    </option>
  ));
  const [name, rename] = useState(sheet.name);
  const [labels, group] = useState(sheet.chart?.labels ?? 0);
  const [values, pick] = useState(sheet.chart?.values ?? Math.min(1, sheet.columns - 1));
  const [across, setAcross] = useState(-1);
  const [style, theme] = useState<Chart["kind"]>(sheet.chart?.kind ?? "column");
  const [title, type] = useState(sheet.chart?.title ?? "");
  const [metric, select] = useState<Pivot["measure"]>("sum");
  const [pivotName, relabel] = useState("Summary" + (book.tabs.length + 1));
  const [target, column] = useState(col);
  const existing = sheet.rules.find((r) => r.column === target);
  const [limit, limitTo] = useState<Validation["kind"]>(existing?.kind ?? "whole");
  const [list, options] = useState(existing?.choices.join(", ") ?? "");
  const tmp = { title, labels, values, kind: style };
  const points = kind === "Chart" ? series(sheet, read, tmp) : [];
  const perform = (fn: () => void) => {
    try {
      fail("");
      fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Check your changes.");
    }
  };
  const applyRule = (clear = false) => {
    const choices =
      limit === "list"
        ? [
            ...new Set(
              list
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            ),
          ]
        : [];
    const next = sheet.rules.filter((r) => r.column !== target);
    if (!clear) next.push({ kind: limit, choices, column: target });
    const changed = parseBook({ ...book, tabs: book.tabs.map((t) => (t === sheet ? { ...t, rules: next } : t)) });
    change(changed);
    close();
  };
  return (
    <aside className="book-panel" aria-label={kind + " options"}>
      <header>
        <strong>{kind === "Pivot" ? "Pivot summary" : kind === "Validation" ? "Data validation" : kind}</strong>
        <RowAction aria-label="Close panel" onClick={close}>
          ×
        </RowAction>
      </header>
      {kind === "Help" ? (
        <>
          <p>
            Type a formula into a cell or the formula bar. Use Excel-style references, commas and English names. Start with an apostrophe to keep
            text literal.
          </p>
          <code>=SUM(B2:B12)</code>
          <code>=IF(C3&gt;0,B3/C3,0)</code>
          <code>=AVERAGE(Data!B2:B5)</code>
          <p>
            Includes arithmetic, logic, lookups, dates, text, rounding and conditional totals. External links, macros and arbitrary functions are
            unavailable.
          </p>
          <p>
            Double-click or press Enter to edit. Shift-click to select a range. Use Tab or arrows to move. Paste a table to insert literal cells.
            Use Ctrl or ⌘ with Z to undo.
          </p>
          <p>
            Up to 12 tabs, 2,000 rows and 64 columns each, 20,000 populated cells and 1,000 formulas per workbook. Calculated locally with
            IronCalc. Dates use UTC.
          </p>
        </>
      ) : kind === "Sheets" ? (
        <>
          <label>
            Worksheet name
            <Input value={name} onChange={(e) => rename(e.target.value)} maxLength={31} />
          </label>
          <p>Use letters, numbers and underscores. Start with a letter or underscore. Referenced sheets keep their names.</p>
          <Button
            disabled={name === sheet.name}
            onClick={() =>
              perform(() => {
                if (
                  book.tabs.some((t) =>
                    Object.values(t.cells).some(
                      (c) => c.input.startsWith("=") && c.input.toLowerCase().includes(sheet.name.toLowerCase() + "!"),
                    ),
                  )
                )
                  throw Error("Update formulas that reference this sheet before renaming it.");
                change(parseBook({ ...book, tabs: book.tabs.map((t) => (t === sheet ? { ...t, name } : t)) }));
                close();
              })
            }
          >
            Rename sheet
          </Button>
          <CheckField className="book-check" checked={sheet.freeze} onChange={() => update({ freeze: !sheet.freeze })} label="Freeze first row" />
          <Button
            disabled={book.tabs.length >= MAX_TABS}
            onClick={() =>
              perform(() => {
                let n = 1;
                while (book.tabs.some((t) => t.name.toLowerCase() === "copy" + n)) n++;
                change(parseBook({ ...book, tabs: [...book.tabs, { ...sheet, name: "Copy" + n }] }), book.tabs.length);
                close();
              })
            }
          >
            Duplicate sheet
          </Button>
          <Button
            disabled={book.tabs.length < 2}
            onClick={() =>
              perform(() => {
                change(parseBook({ ...book, tabs: book.tabs.filter((t) => t !== sheet) }), 0);
                close();
              })
            }
          >
            Remove sheet
          </Button>
          <p>You can undo removal before saving.</p>
        </>
      ) : kind === "Validation" ? (
        <>
          <label>
            Column
            <Select
              value={target}
              onValueChange={(nextValue) => {
                const n = Number(nextValue),
                  prev = sheet.rules.find((r) => r.column === n);
                column(n);
                limitTo(prev?.kind ?? "whole");
                options(prev?.choices.join(", ") ?? "");
              }}
            >
              {columns}
            </Select>
          </label>
          <label>
            Accept
            <Select value={limit} onValueChange={(nextValue) => limitTo(nextValue as typeof limit)}>
              <option value="whole">Whole number</option>
              <option value="positive">Zero or greater</option>
              <option value="percent">0% to 100%</option>
              <option value="list">Dropdown list</option>
            </Select>
          </label>
          {limit === "list" && (
            <label>
              Choices, separated by commas
              <Input value={list} onChange={(e) => options(e.target.value)} maxLength={250} placeholder="New, In progress, Done" />
            </label>
          )}
          <p>Applies below the heading. Empty cells are allowed. Correct invalid values before saving.</p>
          <Button variant="primary" onClick={() => perform(() => applyRule())}>
            Apply rule
          </Button>
          {existing && <Button onClick={() => perform(() => applyRule(true))}>Remove rule</Button>}
        </>
      ) : (
        <>
          {kind === "Chart" ? (
            <>
              <label>
                Chart title
                <Input value={title} onChange={(e) => type(e.target.value)} maxLength={80} placeholder="Visits by site" />
              </label>
              <label>
                Chart type
                <Select value={style} onValueChange={(nextValue) => theme(nextValue as typeof style)}>
                  <option value="column">Columns</option>
                  <option value="line">Line</option>
                  <option value="pie">Pie</option>
                </Select>
              </label>
            </>
          ) : (
            <label>
              New sheet name
              <Input value={pivotName} onChange={(e) => relabel(e.target.value)} maxLength={31} />
            </label>
          )}
          <label>
            {kind === "Chart" ? "Labels" : "Group rows by"}
            <Select value={labels} onValueChange={(nextValue) => group(Number(nextValue))}>
              {columns}
            </Select>
          </label>
          {kind === "Pivot" && (
            <label>
              Across columns
              <Select value={across} onValueChange={(nextValue) => setAcross(Number(nextValue))}>
                <option value="-1">No column grouping</option>
                {columns}
              </Select>
            </label>
          )}
          <label>
            Values
            <Select value={values} onValueChange={(nextValue) => pick(Number(nextValue))}>
              {columns}
            </Select>
          </label>
          {kind === "Pivot" ? (
            <>
              <label>
                Summarize by
                <Select value={metric} onValueChange={(nextValue) => select(nextValue as typeof metric)}>
                  <option value="sum">Sum</option>
                  <option value="average">Average</option>
                  <option value="count">Count nonempty</option>
                </Select>
              </label>
              <p>
                Rows 2–{Math.max(2, dataRows(sheet) + 1)}. Creates a cross-tab with Excel formulas. Rebuild it when you add rows or categories.
              </p>
              <Button
                variant="primary"
                disabled={book.tabs.length >= MAX_TABS}
                onClick={() =>
                  perform(() => {
                    change(
                      pivot(book, tab, read, { name: pivotName, group: labels, values, measure: metric, ...(across < 0 ? {} : { across }) }),
                      book.tabs.length,
                    );
                    close();
                  })
                }
              >
                Create summary
              </Button>
            </>
          ) : (
            <>
              <Plot sheet={sheet} chart={tmp} read={read} />
              <Button
                variant="primary"
                disabled={!points.length || (style === "pie" && (!points.some((p) => p.n > 0) || points.some((p) => p.n < 0)))}
                onClick={() =>
                  perform(() => {
                    update({ chart: { ...tmp, title: title.trim() || labelOf(sheet, values) } });
                    close();
                  })
                }
              >
                {sheet.chart ? "Update chart" : "Add chart"}
              </Button>
              {sheet.chart && (
                <Button
                  onClick={() => {
                    update({ chart: undefined });
                    close();
                  }}
                >
                  Remove chart
                </Button>
              )}
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </aside>
  );
}
