import { RowAction } from "../../components/actions";
import { Select } from "../../components/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  indentWithTab,
  redo,
  redoDepth,
  simplifySelection,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { changeLanguage, languageFor, languages } from "./source-languages";
import { canHighlight, codeName, type codeLayout } from "./source-tools";
import { CodeFind, CodeLine, currentMatch, matches, showHits } from "./source-panel";
import "./source-editor.css";

const syntax = new Compartment(),
  preference = new Compartment(),
  editing = new Compartment();
const markers = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(showHits)) {
        const { hits, index } = effect.value;
        return Decoration.set(hits.map((h, i) => (i === index ? currentMatch : matches).range(h.from, h.to)));
      }
    return tr.docChanged ? Decoration.none : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function preferences(wrap: boolean, spacing: string) {
  return [
    wrap ? EditorView.lineWrapping : [],
    EditorState.tabSize.of(spacing === "2" ? 2 : 4),
    indentUnit.of(spacing === "tabs" ? "\t" : " ".repeat(Number(spacing))),
  ];
}
const editable = (enabled: boolean) => [EditorState.readOnly.of(!enabled), EditorView.editable.of(enabled)];

type Props = {
  name: string;
  rename?: (name: string) => void;
  text: string;
  change: (text: string) => void;
  busy: boolean;
  focus: boolean;
  layout: ReturnType<typeof codeLayout>;
};

function position(view: EditorView) {
  const cursor = view.state.selection.main;
  const line = view.state.doc.lineAt(cursor.head);
  return {
    from: cursor.from,
    to: cursor.to,
    line: line.number,
    column: cursor.head - line.from + 1,
    canUndo: undoDepth(view.state) > 0,
    canRedo: redoDepth(view.state) > 0,
  };
}

export default function SourceEditor({ name, rename, text, change, busy, focus, layout }: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const current = useRef<EditorView | null>(null);
  const onEdit = useRef(change);
  useLayoutEffect(() => { onEdit.current = change; });
  const [wrap, setWrap] = useState(false);
  const [spacing, setSpacing] = useState(() => (/^\t/m.test(text) ? "tabs" : /^\s{4}\S/m.test(text) && !/^ {2}\S/m.test(text) ? "4" : "2"));
  const [info, report] = useState<ReturnType<typeof position>>();
  const [tool, show] = useState<{panel:"find" | "line"; view: EditorView}>();
  const panel = tool?.panel;
  const [problem, failed] = useState<typeof language>();
  const [escape, explain] = useState(false);
  const language = languageFor(rename ? codeName(name) : name);
  const allowed = useMemo(() => canHighlight(text), [text]);
  const enabled = allowed ? language : undefined;
  const broken = !!enabled && enabled === problem;
  const close = () => {
    show(undefined);
    current.current?.focus();
  };

  const initial = useRef({ focus, text, busy, wrap, spacing });
  useLayoutEffect(() => {
    // The editing session owns a single history. Updating the filename,
    // changing language and autosaving a draft must not rebuild this view.
    let lastEscape = -Infinity;
    const view = new EditorView({
      parent: parent.current!,
      doc: initial.current.text,
      extensions: [
        history(),
        lineNumbers(),
        foldGutter(),
        highlightSpecialChars(),
        bracketMatching(),
        indentOnInput(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        syntaxHighlighting(classHighlighter),
        markers,
        syntax.of([]),
        preference.of(preferences(initial.current.wrap, initial.current.spacing)),
        editing.of(editable(!initial.current.busy)),
        EditorView.contentAttributes.of({
          "aria-label": "Code snippet content",
          tabindex: "0",
          "aria-multiline": "true",
          "aria-description": "Tab indents lines. Press Escape, then Tab to move focus.",
          spellcheck: "false",
          autocapitalize: "off",
          autocorrect: "off",
          translate: "no",
        }),
        keymap.of([
          ...historyKeymap,
          ...foldKeymap,
          ...defaultKeymap.filter((binding) => binding.key !== "Escape"),
          indentWithTab,
          {
            key: "Escape",
            run: (editor) => {
              const now = performance.now();
              if (now - lastEscape < 2000) return false;
              lastEscape = now;
              simplifySelection(editor);
              editor.setTabFocusMode(2000);
              explain(true);
              return true;
            },
          },
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) onEdit.current(u.state.doc.toString());
          if (u.selectionSet || u.docChanged) report(position(u.view));
        }),
      ],
    });
    current.current = view;
    report(position(view));
    const frame = initial.current.focus ? requestAnimationFrame(() => view.focus()) : 0;
    return () => {
      if (frame) cancelAnimationFrame(frame);
      current.current = null;
      view.destroy();
    };
  }, []);
  useEffect(() => {
    if (!escape) return;
    const timer = setTimeout(() => explain(false), 2000);
    return () => clearTimeout(timer);
  }, [escape]);
  useLayoutEffect(() => {
    const view = current.current;
    if (!view) return;
    view.dispatch({ effects: preference.reconfigure(preferences(wrap, spacing)) });
    // Wrapping can add several screenfuls above a line we just jumped to.
    // Wait for the editor's measure pass. Font and gutter metrics can
    // both change where a wrapped line ends, especially on a phone.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "center" }) });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [wrap, spacing]);
  useLayoutEffect(() => {
    current.current?.dispatch({ effects: editing.reconfigure(editable(!busy)) });
  }, [busy]);
  useEffect(() => {
    let active = true;
    const view = current.current!;
    view.dispatch({ effects: syntax.reconfigure([]) });
    if (enabled)
      void enabled
        .load()
        .then((extension) => {
          if (active) { failed(undefined); view.dispatch({ effects: syntax.reconfigure(extension) }); }
        })
        .catch(() => {
          if (active) failed(enabled);
        });
    return () => {
      active = false;
    };
  }, [enabled]);

  const command = (fn: (v: EditorView) => boolean) => {
    const v = current.current;
    if (v && !busy) {
      fn(v);
      v.focus();
    }
  };
  const tools = useRef<HTMLDivElement>(null);
  function open(target: "find" | "line") {
    if (panel === target) {
      const input = tools.current?.querySelector<HTMLInputElement>(".files-code-search input");
      input?.focus();
      input?.select();
    } else if (current.current) show({panel:target, view:current.current});
  }
  return (
    <div
      className="files-code"
      ref={tools}
      onKeyDownCapture={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (panel && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        } else if ((e.ctrlKey || e.metaKey) && !e.altKey && ["f", "g"].includes(e.key.toLowerCase())) {
          e.preventDefault();
          e.stopPropagation();
          open(e.key.toLowerCase() === "f" ? "find" : "line");
        } else if (escape && e.key !== "Escape") explain(false);
      }}
    >
      <div className="files-code-tools" role="group" aria-label="Code tools">
        {rename ? (
          <Select
            aria-label="Language and file extension"
            disabled={busy}
            value={language?.title ?? ""}
            onValueChange={(nextValue) => {
              const chosen = languages.find((l) => l.title === nextValue);
              if (chosen) rename(changeLanguage(name, chosen));
            }}
          >
            {!language && (
              <option value="" disabled>
                Other language
              </option>
            )}
            {languages.map((l) => (
              <option key={l.title} value={l.title}>
                {l.title} (.{l.extensions[0]})
              </option>
            ))}
          </Select>
        ) : (
          <strong>{language?.title ?? "Source"}</strong>
        )}
        <RowAction type="button" disabled={!info?.canUndo || busy} onClick={() => command(undo)}>
          Undo
        </RowAction>
        <RowAction type="button" disabled={!info?.canRedo || busy} onClick={() => command(redo)}>
          Redo
        </RowAction>
        <RowAction type="button" aria-pressed={panel === "find"} onClick={() => (panel === "find" ? close() : open("find"))}>
          Find
        </RowAction>
        <RowAction type="button" aria-pressed={panel === "line"} onClick={() => (panel === "line" ? close() : open("line"))}>
          Go to line
        </RowAction>
        <RowAction type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          Wrap
        </RowAction>
      </div>
      {tool &&
        info &&
        (panel === "find" ? (
          <CodeFind text={text} view={tool.view} serialize={layout.serialize} selection={info} busy={busy} close={close} />
        ) : panel === "line" ? (
          <CodeLine view={tool.view} close={close} />
        ) : null)}
      {(!allowed || broken) && (
        <p className="files-code-note" role="status">
          {broken ? "Highlighting couldn’t load. You can still edit and save." : "Highlighting is off for large files or long lines."}
        </p>
      )}
      {layout.mixed && <p className="files-code-note">Mixed line endings. Editing will use {layout.label} throughout.</p>}
      <div className="files-code-surface" ref={parent} />
      <div className="files-code-tools files-code-status">
        <span>{info ? "Ln " + info.line + ", Col " + info.column : "Opening…"}</span>
        <span className="files-code-eol">{layout.label}</span>
        <Select aria-label="Indentation" value={spacing} onValueChange={(nextValue) => setSpacing(nextValue)}>
          <option value="2">2 spaces</option>
          <option value="4">4 spaces</option>
          <option value="tabs">Tabs</option>
        </Select>
        <RowAction type="button" disabled={busy} onClick={() => command(indentLess)}>
          Outdent
        </RowAction>
        <RowAction type="button" disabled={busy} onClick={() => command(indentMore)}>
          Indent
        </RowAction>
      </div>
      <span role="status" className={escape ? "files-code-note" : "sr-only"}>
        {escape ? "Press Tab to move focus or Escape again to close." : ""}
      </span>
    </div>
  );
}
