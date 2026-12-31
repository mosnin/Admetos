import { useDeferredValue, useMemo, useState } from "react";
import { Button, CheckField, InputField, Modal, Select, inputCls } from "../../components/ui";
import { changes, editRange, type RangeEdit } from "./sheet-edit";
import { readRange, rectangle, type Point } from "./sheet-view";
import { columnLabel } from "./table";

export function EditCells({
  rows,
  columns,
  order,
  initial,
  close,
  apply,
}: {
  rows: string[][];
  columns: number;
  order: number[];
  initial: string;
  close: () => void;
  apply: (next: string[][], label: string, target: Point) => void;
}) {
  const [text, enter] = useState(initial);
  const [draft, set] = useState<RangeEdit>({ mode: "value", needle: "", value: "", whole: false });
  const { mode } = draft;
  const edit = useDeferredValue(draft);
  const address = useDeferredValue(text);
  const plan = useMemo(() => {
    const corners = readRange(address, order, columns, rows.length);
    return corners ? editRange(rows, columns, rectangle(...corners), edit) : undefined;
  }, [rows, columns, order, edit, address]);
  const pending = edit !== draft || text !== address;
  const active = !pending && plan && "rows" in plan && plan.count > 0;
  const rowAction = mode === "insertRows" || mode === "removeRows";
  const colAction = mode === "insertColumns" || mode === "removeColumns";
  const unit = rowAction ? "row" : colAction ? "column" : "cell";
  const remove = mode === "removeRows" || mode === "removeColumns";
  const verb = remove ? "Delete" : rowAction || colAction ? "Insert" : "Change";
  const description =
    mode === "down"
      ? "Copy the first row of the range into each row below it."
      : mode === "right"
        ? "Copy the first column of the range into each column to its right."
        : mode === "clear"
          ? "Keep the rows and columns and empty the selected cells."
          : mode === "replace"
            ? "Match exact capitalization. A blank replacement removes the matching text."
            : mode === "value"
              ? "Use the same text or number in every cell. Files does not calculate formulas in CSV or TSV."
              : remove
                ? "Delete entire " + unit + "s, including values outside the selected cells."
                : "Use the number of selected " + unit + "s to insert empty " + unit + "s.";
  return (
    <Modal
      open
      title="Edit range"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!active}
            onClick={() => {
              if (!active) return;
              apply(
                plan.rows,
                remove
                  ? "deletion"
                  : rowAction || colAction
                    ? "insertion"
                    : mode === "replace"
                      ? "replacement"
                      : mode === "clear"
                        ? "clear"
                        : "fill",
                plan.target,
              );
            }}
          >
            {remove ? "Delete " + unit + "s" : "Apply changes"}
          </Button>
        </>
      }
    >
      <div className="files-filter-rows files-range-editor">
        <div className="files-filter-order">
          <label>
            Cell or range
            <InputField
              autoFocus
              className={inputCls}
              maxLength={32}
              placeholder="B2 or B2:D14"
              value={text}
              aria-invalid={!pending && !plan}
              onChange={(e) => enter(e.target.value)}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <Button size="sm" onClick={() => enter("A1:" + columnLabel(columns - 1) + rows.length)}>
            Entire sheet
          </Button>
        </div>
        <label>
          Action
          <Select value={mode} onValueChange={(nextValue) => set({ ...draft, mode: nextValue as RangeEdit["mode"] })}>
            {Object.entries(changes).map(([id, label]) => (
              <option value={id} key={id}>
                {label}
              </option>
            ))}
          </Select>
        </label>
        <p>{description}</p>
        {mode === "replace" && (
          <label>
            Find text
            <InputField
              className={inputCls}
              value={draft.needle}
              maxLength={512}
              onChange={(e) => set({ ...draft, needle: e.currentTarget.value })}
            />
          </label>
        )}
        {(mode === "value" || mode === "replace") && (
          <label>
            {mode === "value" ? "Value" : "Replace with"}
            <InputField
              className={inputCls}
              value={draft.value}
              maxLength={2048}
              onChange={(e) => set({ ...draft, value: e.currentTarget.value })}
            />
          </label>
        )}
        {mode === "replace" && (
          <CheckField checked={draft.whole} onChange={(e) => set({ ...draft, whole: e.currentTarget.checked })} label={<>Match entire
            cell</>} />
        )}
        <div role="status">
          {pending
            ? "Checking range…"
            : !plan
              ? "Choose cells inside this sheet."
              : "error" in plan
                ? plan.error
                : !plan.count
                  ? "No cells would change."
                  : verb +
                    " " +
                    plan.count.toLocaleString() +
                    " " +
                    unit +
                    (plan.count === 1 ? "" : "s") +
                    ". You can undo this before saving."}
        </div>
      </div>
    </Modal>
  );
}

type Tool = { label: string; mobile?: string; disabled?: boolean; run: () => void };
export function EditTools({
  undo,
  redo,
  restore,
  actions,
}: {
  undo?: string;
  redo?: string;
  restore: (direction: "undo" | "redo") => void;
  actions: Tool[];
}) {
  return (
    <>
      {(undo || redo) && (
        <span className="inline-flex items-center gap-1">
          {undo && (
            <Button size="sm" aria-label={"Undo " + undo} title="Undo (Ctrl/⌘ + Z)" onClick={() => restore("undo")}>
              Undo<span className="files-grid-wide">{undo}</span>
            </Button>
          )}
          {redo && (
            <Button size="sm" aria-label={"Redo " + redo} title="Redo (Ctrl/⌘ + Shift + Z)" onClick={() => restore("redo")}>
              Redo<span className="files-grid-wide">{redo}</span>
            </Button>
          )}
        </span>
      )}
      {actions.map(({ label, disabled, run }, i) => (
        <Button key={i} size="sm" variant={i < 2 ? undefined : "ghost"} className="files-grid-wide" disabled={disabled} onClick={run}>
          {label}
        </Button>
      ))}
      <Select
        aria-label="Rows and columns"
        className="files-grid-compact"
        value=""
        onValueChange={(nextValue) => {
          const key = nextValue;
          if (key === "") return;
          const action = actions[Number(key)];
          if (action && !action.disabled) action.run();
        }}
      >
        <option value="" disabled>
          Rows &amp; columns
        </option>
        {actions.map(({ label, mobile, disabled }, i) => (
          <option key={i} value={i} disabled={disabled}>
            {mobile ?? label}
          </option>
        ))}
      </Select>
    </>
  );
}
