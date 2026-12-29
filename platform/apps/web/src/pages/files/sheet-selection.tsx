import { type ClipboardEvent, useCallback, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui";
import { type Point, cellName, rangeFacts, rectangle, selectedText } from "./sheet-view";

const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 10 });
const tooLarge = "Select fewer cells to copy. The limit is 150,000 cells or 4 MiB of text.";
type SelectionProps = {
  rows: string[][];
  order: number[];
  row: number;
  col: number;
  width: number;
  allowCopy: boolean;
  focus: (y: number, x: number) => void;
};
export function useSheetSelection({ rows, order, row, col, width, allowCopy, focus }: SelectionProps) {
  const [anchor, start] = useState<Point>(),
    [notice, announce] = useState("");
  const drag = useRef<Point | undefined>(undefined);
  const range = useMemo(() => (anchor ? rectangle(anchor, [row, col]) : undefined), [anchor, row, col]);
  const facts = useMemo(() => (range ? rangeFacts(rows, range) : undefined), [range, rows]);
  const current = cellName([row, col], order);
  const first = anchor ? cellName(anchor, order) : current;
  const name = first === current ? first : first + ":" + current;
  const clear = useCallback(() => {
    start(undefined);
    announce("");
    drag.current = undefined;
  }, []);
  const select = (from: Point, to: Point) => {
    start(from);
    announce("");
    focus(to[0], to[1]);
  };
  const extend = (y: number, x: number) =>
    select(anchor ?? [row, col], [Math.max(0, Math.min(rows.length - 1, y)), Math.max(0, Math.min(width - 1, x))]);
  function copy(e?: ClipboardEvent) {
    if (!allowCopy || !range) return;
    const data = selectedText(rows, range);
    e?.preventDefault();
    if (data === undefined) {
      announce(tooLarge);
      return;
    }
    if (e) {
      e.clipboardData.setData("text/plain", data);
      announce("Copied values");
    } else if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(data).then(
        () => announce("Copied values"),
        () => announce("Use Ctrl or Command with C in the grid."),
      );
    } else announce("Use Ctrl or Command with C in the grid.");
  }
  const pointer = (y: number, x: number): React.TdHTMLAttributes<HTMLTableCellElement> => ({
    onPointerDown: (e) => {
      if (e.button !== 0 || !e.isPrimary || e.metaKey || e.ctrlKey) return;
      if (e.shiftKey) {
        e.preventDefault();
        extend(y, x);
        return;
      }
      clear();
      if (e.pointerType === "mouse") drag.current = [y, x];
    },
    onPointerEnter: (e) => {
      if (!drag.current || e.pointerType !== "mouse") return;
      if (e.buttons !== 1) {
        drag.current = undefined;
        return;
      }
      const [a, b] = drag.current;
      if (!anchor && y === a && x === b) return;
      // Keep normal text selection within a single cell. Crossing
      // into a second cell switches to rectangular selection.
      window.getSelection()?.removeAllRanges();
      select(drag.current, [y, x]);
    },
    onPointerUp: () => {
      drag.current = undefined;
    },
    onPointerCancel: () => {
      drag.current = undefined;
    },
    onDoubleClick: () => {
      clear();
    },
    onCopy: (e) => {
      if (range) copy(e);
    },
  });
  const selected = (y: number, x: number) => !!range && y >= range.first && y <= range.last && x >= range.left && x <= range.right;
  const info = facts && (
    <div className="files-sheet-summary">
      <div role="status">
        <strong>{name}</strong>
        <span>
          {number.format(facts.total)} {facts.total === 1 ? "cell" : "cells"}
        </span>
        <span>Filled {number.format(facts.count)}</span>
        {facts.numbers > 0 && (
          <>
            <span>Numbers {number.format(facts.numbers)}</span>
            {facts.sum === undefined ? (
              <span>Sum outside numeric range</span>
            ) : (
              <>
                <span>Sum {number.format(facts.sum)}</span>
                <span>Average {number.format(facts.mean!)}</span>
              </>
            )}
            <span>Min {number.format(facts.min!)}</span>
            <span>Max {number.format(facts.max!)}</span>
          </>
        )}
        {notice && <span>{notice}</span>}
      </div>
      {allowCopy && (
        <Button size="sm" onClick={() => copy()}>
          Copy values
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          clear();
          focus(row, col);
        }}
      >
        Clear selection
      </Button>
    </div>
  );
  return { active: !!anchor, name, info, select, extend, clear, pointer, selected, copy };
}
