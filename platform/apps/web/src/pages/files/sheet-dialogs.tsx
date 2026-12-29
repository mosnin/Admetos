import { useDeferredValue, useMemo, useState } from "react";
import { Button, Modal, inputCls } from "../../components/ui";
import { columnLabel } from "./table";
import { type Point, type Rule, type SheetView, emptyRule, hasInput, numeric, readRange, tests, validRule, viewRows } from "./sheet-view";

type FilterProps = {
  rows: string[][];
  columns: number;
  column: number;
  initial?: SheetView;
  close: () => void;
  apply: (view?: SheetView) => void;
};
export function FilterRows({ rows, columns, column, initial, close, apply }: FilterProps) {
  const [view, set] = useState<SheetView>(() => initial ?? { header: rows.length > 1, rules: [emptyRule(column)] });
  const draft = useDeferredValue(view);
  const active = (v: SheetView) => ({ ...v, rules: v.rules.filter(validRule) });
  const invalid = view.rules.some((rule) => numeric(rule.op) && !validRule(rule));
  const next = active(view);
  const matches = useMemo(() => viewRows(rows, active(draft)).length - Number(draft.header && !!rows.length), [rows, draft]);
  const labels = Array.from({ length: columns }, (_, i) => {
    const heading = view.header ? rows[0]?.[i]?.trim() : "";
    return (
      <option key={i} value={i}>
        {columnLabel(i)}
        {heading ? " · " + heading.slice(0, 60) : ""}
      </option>
    );
  });
  const update = (i: number, change: Partial<Rule>) =>
    set({ ...view, rules: view.rules.map((rule, n) => (n === i ? { ...rule, ...change } : rule)) });
  const save = () => {
    if (invalid) return;
    apply(next.rules.length || next.order ? next : undefined);
  };
  return (
    <Modal
      open
      title="Filter and sort"
      onClose={close}
      wide
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={invalid} onClick={save}>
            Apply view
          </Button>
        </>
      }
    >
      <div className="files-filter-rows">
        <p>Only your preview changes. Comments stay with their original cells. Editing and exports use the full sheet.</p>
        <label>
          <input type="checkbox" checked={view.header} onChange={(e) => set({ ...view, header: e.currentTarget.checked })} /> Keep the first
          row as a header
        </label>
        <div className="files-filter-order">
          <label>
            Sort by
            <select
              value={view.order?.column ?? ""}
              onChange={(e) =>
                set({
                  ...view,
                  order: e.currentTarget.value
                    ? { column: Number(e.currentTarget.value), ascending: view.order?.ascending ?? true }
                    : undefined,
                })
              }
            >
              <option value="">Original order</option>
              {labels}
            </select>
          </label>
          {view.order && (
            <label>
              Direction
              <select
                value={view.order.ascending ? "up" : "down"}
                onChange={(e) => set({ ...view, order: { column: view.order!.column, ascending: e.currentTarget.value === "up" } })}
              >
                <option value="up">Ascending</option>
                <option value="down">Descending</option>
              </select>
            </label>
          )}
        </div>
        {view.rules.length > 0 && <strong>Match all conditions</strong>}
        {view.rules.map((rule, i) => {
          const id = i + 1;
          const bad = numeric(rule.op) && !validRule(rule);
          return (
            <div key={i} className="files-filter-rule" role="group" aria-label={"Condition " + id}>
              <select
                aria-label={"Column " + id}
                value={rule.column}
                onChange={(e) => update(i, { column: Number(e.currentTarget.value) })}
              >
                {labels}
              </select>
              <select
                aria-label={"Comparison " + id}
                value={rule.op}
                onChange={(e) => update(i, { op: e.currentTarget.value as Rule["op"] })}
              >
                {Object.entries(tests).map(([op, label]) => (
                  <option key={op} value={op}>
                    {label}
                  </option>
                ))}
              </select>
              {hasInput(rule.op) && (
                <input
                  className={inputCls}
                  aria-label={"Value " + id}
                  placeholder={numeric(rule.op) ? "Number" : "Filter text"}
                  maxLength={256}
                  value={rule.value}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      save();
                    }
                  }}
                  onChange={(e) => update(i, { value: e.currentTarget.value })}
                  aria-invalid={bad}
                />
              )}
              <Button
                size="sm"
                variant="ghost"
                aria-label={"Remove condition " + id}
                onClick={() => set({ ...view, rules: view.rules.filter((_, n) => i !== n) })}
              >
                Remove
              </Button>
            </div>
          );
        })}
        <div className="files-view-actions">
          <Button size="sm" disabled={view.rules.length >= 5} onClick={() => set({ ...view, rules: [...view.rules, emptyRule(column)] })}>
            Add condition
          </Button>
          <Button size="sm" variant="ghost" onClick={() => set({ header: view.header, rules: [] })}>
            Reset
          </Button>
          <span role="status">
            {invalid
              ? "Enter a decimal number such as 12.5."
              : matches.toLocaleString() + (matches === 1 ? " matching row" : " matching rows")}
          </span>
        </div>
      </div>
    </Modal>
  );
}

type RangeProps = {
  current: string;
  filtered: boolean;
  order: number[];
  width: number;
  total: number;
  select: (start: Point, end: Point) => void;
  close: () => void;
};
export function SelectCells({ current, filtered, order, width, total, select, close }: RangeProps) {
  const [text, set] = useState(current);
  const range = readRange(text, order, width, total);
  const confirm = () => {
    if (range) select(...range);
  };
  return (
    <Modal
      open
      title="Select cells"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={confirm} disabled={!range}>
            Select range
          </Button>
        </>
      }
    >
      <div className="files-select-cells">
        <label>
          Cell or range
          <input
            className={inputCls}
            autoFocus
            maxLength={32}
            value={text}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                confirm();
              }
            }}
            placeholder="B2 or B2:D14"
            aria-invalid={!range}
          />
        </label>
        <p>
          {filtered
            ? "Use original row numbers. Only rows between the two visible endpoints in this view are selected."
            : "Enter an address such as B2 or B2:D14. You can also extend a selection with Shift and the arrow keys."}
        </p>
        {!range && <p role="status">Choose cells visible in this worksheet.</p>}
        <Button size="sm" onClick={() => select([0, 0], [order.length - 1, width - 1])}>
          Select all visible cells
        </Button>
      </div>
    </Modal>
  );
}
