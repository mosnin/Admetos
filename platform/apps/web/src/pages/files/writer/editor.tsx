import { Folder as JigFolder, Grid2x2 as JigGrid2x2, Link2 as JigLink2, PanelLeft as JigPanelLeft, Rows3 as JigRows3, Search as JigSearch } from "@orbit/core/icons";
import { RowAction } from "../../../components/actions";
import { InputField, Select } from "../../../components/ui";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DocumentEditor } from "../coedit/document";
import { NodeSelection, TextSelection, type Command, type EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Node as Doc } from "prosemirror-model";
import { undo, redo, undoDepth, redoDepth } from "prosemirror-history";
import { toggleMark, setBlockType } from "prosemirror-commands";
import { isInTable, addColumnAfter, addRowAfter, deleteRow, deleteColumn, deleteTable, toggleHeaderRow } from "prosemirror-tables";
import { paper, palette, initial, template, writerData, WORD_TYPE } from "./model";
import { editing, setColor, list, insert, goTo, find, alignText } from "./editing";
import { wordFile } from "./word";
import { AddToDocument, type Adding } from "./insert";
import { InvalidSource, NativeFrame, type EditorProps } from "../native-editor";
import "prosemirror-view/style/prosemirror.css";
import "prosemirror-tables/style/tables.css";
import "prosemirror-gapcursor/style/gapcursor.css";
import "./writer.css";

export default function Writer(props: EditorProps) {
  const [start] = useState(() => {
    try {
      return initial(props.draft.writer!, props.draft.recovery ? props.draft.text : undefined);
    } catch {
      return undefined;
    }
  });
  return start ? <Compose {...props} start={start} /> : <InvalidSource close={props.onClose} />;
}
function metrics(doc: Doc) {
  const text = doc.textBetween(0, doc.content.size, " ", " ");
  const headings: { pos: number; level: number; name: string }[] = [];
  doc.forEach((node, offset) => {
    if (node.type.name === "heading" && node.textContent.trim())
      headings.push({ pos: offset + 1, level: node.attrs.level, name: node.textContent });
  });
  return { words: text.match(/\S+/gu)?.length ?? 0, headings, chars: text.length };
}
const marks = [
  ["bold", "Bold", "B"],
  ["italic", "Italic", "I"],
  ["underline", "Underline", "U"],
  ["strike", "Strikethrough", "S"],
  ["code", "Inline code", "<>"],
  ["highlight", "Highlight", "ab"],
] as const;
const colors = ["Charcoal", "Gray", "Blue", "Teal", "Rust", "Plum", "Violet", "Red"];
function Compose(props: EditorProps & { start: Doc }) {
  const root = useRef<HTMLDivElement>(null);
  const [state, update] = useState<EditorState>();
  const editor = useRef<EditorView | null>(null);
  const [collaboration] = useState(() => new DocumentEditor(update));
  const [warning, warn] = useState("");
  const [adding, add] = useState<Adding>();
  const [side, setSide] = useState<"find" | "outline">();
  const [scale, zoom] = useState(100);
  const [query, search] = useState(""),
    [replacement, replace] = useState("");
  const [from, skip] = useState(-1);
  const doc = state?.doc ?? props.start;
  const dirty = !doc.eq(props.start) || !!props.draft.imported;
  const { words, headings, chars } = useMemo(() => metrics(doc), [doc]);
  const matches = useMemo(() => find(doc, query), [query, doc]);
  const serialize = useCallback(() => JSON.stringify(writerData(doc)), [doc]);
  useLayoutEffect(() => {
    const view = editing({
      doc: props.start,
      root: root.current!,
      changed: update,
      warn,
      link: () => add("link"),
      find: () => setSide("find"),
    });
    editor.current = view;
    collaboration.mount(view);
    update(view.state);
    return () => {
      editor.current = null;
      collaboration.mount(null);
      view.destroy();
    };
  }, [props.start, collaboration]);
  const run = (command?: Command, focus = true) => {
    const view = editor.current;
    if (!view) return;
    if (command) {
      warn("");
      try {
        if (!command(view.state, view.dispatch, view)) warn("Move the cursor into a paragraph to apply this change.");
      } catch {
        warn("This change isn’t available here. Try another paragraph.");
      }
    }
    if (focus) view.focus();
  };
  const bar = (label: string, icon: ReactNode, handler: () => void, pressed?: boolean, disabled = false, className = "") => (
    <RowAction
      type="button"
      className={className}
      key={label}
      title={label}
      aria-label={label}
      disabled={disabled}
      aria-pressed={pressed}
      onMouseDown={(e) => e.preventDefault()}
      onClick={handler}
    >
      {icon}
    </RowAction>
  );
  const sel = state?.selection;
  const block = sel?.$from.parent;
  const figure = sel instanceof NodeSelection && sel.node.type === paper.nodes.figure ? sel.node : undefined;
  const style = block?.type.name === "heading" ? "h" + block.attrs.level : block?.type.name === "quote" ? "quote" : "paragraph";
  const active = state?.storedMarks ?? sel?.$from.marks() ?? [];
  const current = matches.findIndex((m) => m.from === sel?.from && m.to === sel.to);
  const textStyle = (name: string) =>
    sel && !sel.empty ? doc.rangeHasMark(sel.from, sel.to, paper.marks[name]!) : !!paper.marks[name]!.isInSet(active);
  const empty = doc.childCount === 1 && doc.firstChild?.type === paper.nodes.paragraph && !doc.firstChild.content.size;
  const applyTemplate = (key: string) => {
    if (!empty || !["brief", "report", "minutes"].includes(key)) return;
    const content = template(key as "brief" | "report" | "minutes");
    run((s, dispatch) => {
      const tr = s.tr.replaceWith(0, s.doc.content.size, content.content);
      dispatch?.(tr.setSelection(TextSelection.create(tr.doc, 1, content.firstChild!.content.size + 1)).scrollIntoView());
      return true;
    });
  };
  const findNext = (step: number) => {
    const index = (current >= 0 ? current : from) + step;
    const hit = matches[(index + matches.length) % matches.length];
    if (hit) {
      skip(matches.indexOf(hit));
      run((s, d) => {
        d?.(s.tr.setSelection(TextSelection.create(s.doc, hit.from, hit.to)).scrollIntoView());
        return true;
      }, false);
    }
  };
  const changeFound = (all: boolean) => {
    const targets = all ? matches.slice().reverse() : matches.slice(current, current + 1);
    run((s, dispatch) => {
      const tr = s.tr;
      for (const m of targets) tr.insertText(replacement, m.from, m.to);
      dispatch?.(tr.scrollIntoView());
      return true;
    }, false);
    skip(-1);
  };
  const route = (key: typeof side) => setSide((s) => (s === key ? undefined : key));
  const dateLabel = doc.childCount === 1 ? "1 block" : doc.childCount + " blocks";
  return (
    <NativeFrame
      {...props}
      collaboration={collaboration}
      label="Document"
      extension=".docx"
      mime={WORD_TYPE}
      renderFile={() => wordFile(doc, location.origin)}
      dirty={dirty}
      ready={!!state && !adding}
      serialize={serialize}
    >
      {() => (
        <div className="writer">
          {props.draft.imported && (
            <p className="files-notice">
              Text copy · Photos, styles, fields and original layout stay in the source. This copy saves as a separate Word document.
            </p>
          )}
          <div className="writer-bar" role="toolbar" aria-label="Document tools">
            {bar("Undo", "↶", () => run(undo), undefined, !state || !undoDepth(state), "writer-icon")}
            {bar("Redo", "↷", () => run(redo), undefined, !state || !redoDepth(state), "writer-icon")}
            {bar("Outline", <JigPanelLeft aria-hidden size={16} />, () => route("outline"), side === "outline")}
            {bar("Find and replace", <JigSearch aria-hidden size={16} />, () => route("find"), side === "find")}
            <i />
            <Select value={scale} aria-label="Zoom" onValueChange={(nextValue) => zoom(Number(nextValue))}>
              {[75, 85, 100, 115, 125, 150, 175, 200].map((v) => (
                <option key={v} value={v}>
                  {v}%
                </option>
              ))}
            </Select>
            <Select
              aria-label="Paragraph style"
              value={style}
              onValueChange={(nextValue) => {
                const value = nextValue;
                run(
                  setBlockType(value.startsWith("h") ? paper.nodes.heading! : paper.nodes[value]!, {
                    align: block?.attrs.align ?? "left",
                    ...(value.startsWith("h") ? { level: Number(value[1]) } : {}),
                  }),
                );
              }}
            >
              <option value="paragraph">Normal text</option>
              <option value="h1">Heading 1</option>
              <option value="h2">Heading 2</option>
              <option value="h3">Heading 3</option>
              <option value="quote">Quote</option>
            </Select>
            <i />
            {marks.map(([name, label, icon]) =>
              bar(label, icon, () => run(toggleMark(paper.marks[name]!)), textStyle(name), false, "writer-" + name),
            )}
            <Select
              className="writer-ink"
              aria-label="Text color"
              value={paper.marks.color!.isInSet(active)?.attrs.ink ?? ""}
              onValueChange={(nextValue) => run(setColor(nextValue))}
            >
              <option value="">Color</option>
              {palette.map((color, i) => (
                <option value={color} key={color}>
                  {colors[i]}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Text alignment"
              value={figure?.attrs.align ?? block?.attrs.align ?? "left"}
              onValueChange={(nextValue) => run(alignText(nextValue))}
            >
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
              {!figure && <option value="justify">Justify</option>}
            </Select>
            {bar("Bulleted list", <JigRows3 aria-hidden size={17} />, () => run(list("bullet_list")))}
            {bar("Numbered list", "1.", () => run(list("ordered_list")))}
            <i />
            {bar("Insert link", <JigLink2 aria-hidden size={17} />, () => add("link"), textStyle("link"))}
            {!props.offline && bar(
              "Link to a file",
              <>
                <JigFolder aria-hidden size={15} />
                Files
              </>,
              () => add("file"),
            )}
            {bar("Picture", "Picture", () => add("photo"))}
            {bar(
              "Table",
              <>
                <JigGrid2x2 aria-hidden size={14} />
                Table
              </>,
              () => add("table"),
            )}
            {bar("Page break", "Page break", () => run(insert(paper.node("page_break"))))}
            {bar("Divider", "Divider", () => run(insert(paper.node("rule"))))}
          </div>
          {state && isInTable(state) && (
            <div role="toolbar" className="writer-bar writer-aux" aria-label="Table tools">
              {bar("Add row", "+ Row", () => run(addRowAfter))}
              {bar("Add column", "+ Column", () => run(addColumnAfter))}
              {bar("Delete row", "Remove row", () => run(deleteRow))}
              {bar("Delete column", "Remove column", () => run(deleteColumn))}
              {bar("Toggle header row", "Header row", () => run(toggleHeaderRow))}
              {bar("Delete table", "Remove table", () => run(deleteTable))}
            </div>
          )}
          {figure && (
            <div className="writer-bar writer-aux">
              <label>
                Picture size{" "}
                <Select
                  value={figure.attrs.size}
                  onValueChange={(nextValue) =>
                    run((s, d) => {
                      d?.(s.tr.setNodeMarkup(s.selection.from, undefined, { ...figure.attrs, size: Number(nextValue) }));
                      return true;
                    })}
                >
                  {[25, 50, 75, 100].map((v) => (
                    <option value={v} key={v}>
                      {v}%
                    </option>
                  ))}
                </Select>
              </label>
              <span>{figure.attrs.alt}</span>
            </div>
          )}
          {warning && (
            <p role="alert" className="files-warning">
              {warning}
            </p>
          )}
          <div className="writer-body">
            {side === "outline" && (
              <aside>
                <header>Outline{bar("Close outline", "×", () => route("outline"))}</header>
                {headings.length === 0 && <p>Add a heading to include it here.</p>}
                {headings.map(({ pos, name, level }) => (
                  <RowAction type="button" key={pos} style={{ paddingInlineStart: (level - 1) * 14 + 10 }} onClick={() => run(goTo(pos))}>
                    {name}
                  </RowAction>
                ))}
              </aside>
            )}
            {side === "find" && (
              <aside>
                <header>Find and replace{bar("Close find", "×", () => route("find"))}</header>
                <InputField
                  autoFocus
                  aria-label="Find text"
                  value={query}
                  placeholder="Find"
                  maxLength={250}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") findNext(e.shiftKey ? -1 : 1);
                  }}
                  onChange={(e) => {
                    search(e.target.value);
                    skip(-1);
                  }}
                />
                <p aria-live="polite">
                  {current >= 0 ? current + 1 + " of " : ""}
                  {matches.length}
                  {matches.length === 2000 ? "+" : ""} matches
                </p>
                <div>
                  {bar("Previous match", "Previous", () => findNext(-1), undefined, !matches.length)}
                  {bar("Next match", "Next", () => findNext(1), undefined, !matches.length)}
                </div>
                <InputField
                  aria-label="Replacement"
                  value={replacement}
                  placeholder="Replace with"
                  maxLength={250}
                  onChange={(e) => replace(e.target.value)}
                />
                <div>
                  {bar("Replace", "Replace", () => changeFound(false), undefined, current < 0)}
                  {bar("Replace all", "Replace all", () => changeFound(true), undefined, !matches.length || matches.length === 2000)}
                </div>
              </aside>
            )}
            <div className="writer-scroller">
              {empty && (
                <div className="writer-templates" aria-label="Start from a template">
                  Start with
                  {bar("Project brief", "Project brief", () => applyTemplate("brief"))}
                  {bar("Meeting notes", "Meeting notes", () => applyTemplate("minutes"))}
                  {bar("Status report", "Status report", () => applyTemplate("report"))}
                </div>
              )}
              <div ref={root} style={{ fontSize: scale + "%" }} className="writer-mount" />
            </div>
          </div>
          <div className="writer-foot">
            <span>
              {words.toLocaleString()} {words === 1 ? "word" : "words"} · {chars.toLocaleString()} characters
            </span>
            <span id="writer-hint">Paste as text · Ctrl or ⌘ + K for links · Ctrl or ⌘ + Enter for a page break</span>
            <span>{dateLabel} · DOCX</span>
          </div>
          {adding && state && (
            <AddToDocument
              kind={adding}
              state={state}
              finish={(command) => {
                add(undefined);
                requestAnimationFrame(() => run(command));
              }}
            />
          )}
        </div>
      )}
    </NativeFrame>
  );
}
