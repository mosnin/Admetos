import { RowAction } from "../../components/actions";
import { useEffect, useMemo, useState } from "react";
import { type EditorView, Decoration } from "@codemirror/view";
import { StateEffect } from "@codemirror/state";
import { Button, InputField } from "../../components/ui";
import { limits } from "./formats";
import { type Span, codeMatches, nextHit, changeFits } from "./source-tools";

export const showHits = StateEffect.define<{ hits: Span[]; index: number }>();
export const matches = Decoration.mark({ class: "files-code-hit" });
export const currentMatch = Decoration.mark({ class: "files-code-hit files-code-current" });
type PanelProps = { view: EditorView; close: () => void };

export function CodeFind({
  view,
  close,
  text,
  serialize,
  busy,
  selection,
}: PanelProps & { text: string; serialize: (value: string) => string; busy: boolean; selection: Span }) {
  const [query, setQuery] = useState(() => {
    const selected = text.slice(selection.from, Math.min(selection.to, selection.from + 257));
    return selected.length <= 256 && !selected.includes("\n") ? selected : "";
  });
  const [exact, setExact] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [message, announce] = useState("");
  const hits = useMemo(() => codeMatches(text, query, exact), [text, query, exact]);
  const index = hits?.findIndex((h) => h.from === selection.from && h.to === selection.to) ?? -1;
  const summary = !query
    ? ""
    : !hits
      ? "Over 10,000 matches. Narrow your search."
      : hits.length === 0
        ? "No matches"
        : index >= 0
          ? index + 1 + " of " + hits.length
          : hits.length + (hits.length === 1 ? " match" : " matches");
  useEffect(() => {
    view.dispatch({ effects: showHits.of({ hits: hits ?? [], index }) });
  }, [view, hits, index]);
  useEffect(
    () => () => {
      if (view.dom.isConnected) view.dispatch({ effects: showHits.of({ hits: [], index: -1 }) });
    },
    [view],
  );
  function find(direction: 1 | -1) {
    announce("");
    const hit = hits && nextHit(hits, view.state.selection.main, direction);
    if (!hit) return;
    view.dispatch({ selection: { anchor: hit.from, head: hit.to }, scrollIntoView: true });
  }
  function replace(all: boolean) {
    if (busy || !hits?.length || view.state.doc.toString() !== text) return;
    const hit = nextHit(hits, view.state.selection.main, 1, true);
    if (!hit) return;
    const changes = all ? hits : [hit];
    if (!changeFits(text, changes, replacement, serialize, limits.code!)) {
      announce("That change would exceed the 4 MiB editing limit.");
      return;
    }
    // One undo step for the entire batch. A literal $ or backslash
    // has exactly the same meaning in the field and in the document.
    view.dispatch({
      changes: changes.map((h) => ({ ...h, insert: replacement })),
      selection: { anchor: changes[0]!.from + replacement.length },
      scrollIntoView: true,
      userEvent: "input.replace",
    });
    announce("Replaced " + changes.length + (changes.length === 1 ? " match." : " matches."));
  }
  return (
    <div
      className="files-code-search"
      role="group"
      aria-label="Find and replace"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <div>
        <InputField
          autoFocus
          maxLength={256}
          onFocus={(e) => e.currentTarget.select()}
          aria-label="Find in code"
          placeholder="Find"
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            announce("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              find(e.shiftKey ? -1 : 1);
            }
          }}
        />
        <RowAction
          type="button"
          aria-label="Match case"
          aria-pressed={exact}
          title="Match case"
          onClick={() => {
            setExact(!exact);
            announce("");
          }}
        >
          Aa
        </RowAction>
        <RowAction type="button" disabled={!hits?.length} onClick={() => find(-1)}>
          Previous
        </RowAction>
        <RowAction type="button" disabled={!hits?.length} onClick={() => find(1)}>
          Next
        </RowAction>
      </div>
      <div>
        <InputField
          maxLength={1024}
          aria-label="Replacement"
          placeholder="Replace with"
          value={replacement}
          onChange={(e) => {
            setReplacement(e.currentTarget.value);
            announce("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              replace(false);
            }
          }}
        />
        <RowAction type="button" disabled={busy || !hits?.length} onClick={() => replace(false)}>
          Replace
        </RowAction>
        <RowAction type="button" disabled={busy || !hits?.length} onClick={() => replace(true)}>
          Replace all
        </RowAction>
      </div>
      <div className="files-code-feedback">
        <span role="status">
          {message} {summary}
        </span>
        <RowAction type="button" onClick={close}>
          Close find
        </RowAction>
      </div>
    </div>
  );
}

export function CodeLine({ view, close }: PanelProps) {
  const [line, setLine] = useState("");
  const count = view.state.doc.lines;
  const valid = /^\d+$/.test(line) && Number(line) > 0 && Number(line) <= count;
  const go = () => {
    if (!valid) return;
    view.dispatch({ selection: { anchor: view.state.doc.line(Number(line)).from }, scrollIntoView: true });
    close();
  };
  return (
    <div
      role="group"
      aria-label="Go to line"
      className="files-code-search"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          close();
        }
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          go();
        }
      }}
    >
      <div>
        <InputField
          aria-label="Line number"
          autoFocus
          type="text"
          inputMode="numeric"
          maxLength={8}
          placeholder={"Line 1–" + count}
          value={line}
          aria-invalid={!!line && !valid}
          onChange={(e) => setLine(e.currentTarget.value)}
        />
        <Button size="sm" disabled={!valid} onClick={go}>
          Go
        </Button>
        <Button size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
      {!!line && !valid && <span role="status">Choose a line from 1 to {count}.</span>}
    </div>
  );
}
