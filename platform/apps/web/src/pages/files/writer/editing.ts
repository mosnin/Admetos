import { baseKeymap, chainCommands, liftEmptyBlock, setBlockType, toggleMark } from "prosemirror-commands";
import { history, undo, redo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { EditorState, TextSelection, Plugin, type Command } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { gapCursor } from "prosemirror-gapcursor";
import { goToNextCell, tableEditing } from "prosemirror-tables";
import { liftListItem, splitListItemKeepMarks, sinkListItem, wrapInList } from "prosemirror-schema-list";
import { Fragment, type Node as Doc } from "prosemirror-model";
import { paper, checkDocument, rules } from "./model";

const nodes = paper.nodes;
const marks = paper.marks;
export const insert =
  (node: Doc): Command =>
  (state, dispatch) => {
    if (dispatch) {
      const tr = state.tr.replaceSelectionWith(node, false);
      // A document ending with an atom or a table otherwise has no editable
      // position after it. Keep insertion order and provide a place for typing.
      if (node.isBlock && tr.doc.lastChild?.type === node.type) {
        tr.insert(tr.doc.content.size, paper.node("paragraph"));
        tr.setSelection(TextSelection.atEnd(tr.doc));
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
export const list =
  (kind: "bullet_list" | "ordered_list"): Command =>
  (state, dispatch) => {
    const { $from } = state.selection;
    for (let i = $from.depth; i > 0; i--) {
      const name = $from.node(i).type.name;
      if (name !== "bullet_list" && name !== "ordered_list") continue;
      if (name === kind) return liftListItem(nodes.list_item!)(state, dispatch);
      dispatch?.(state.tr.setNodeMarkup($from.before(i), nodes[kind]).scrollIntoView());
      return true;
    }
    return wrapInList(nodes[kind]!)(state, dispatch);
  };
export const alignText =
  (align: string): Command =>
  (state, dispatch) => {
    const { from, to } = state.selection,
      tr = state.tr;
    state.doc.nodesBetween(from, to, (n, pos) => {
      if (n.isTextblock || n.type === nodes.figure) tr.setNodeMarkup(pos, undefined, { ...n.attrs, align });
    });
    if (!tr.docChanged) return false;
    dispatch?.(tr.scrollIntoView());
    return true;
  };
export const setColor =
  (ink: string): Command =>
  (state, dispatch) => {
    const { from, to, empty } = state.selection,
      tr = state.tr;
    if (empty) {
      tr.removeStoredMark(marks.color!);
      if (ink) tr.addStoredMark(marks.color!.create({ ink }));
    } else {
      tr.removeMark(from, to, marks.color!);
      if (ink) tr.addMark(from, to, marks.color!.create({ ink }));
    }
    dispatch?.(tr);
    return true;
  };
export const setLinks =
  (links: { label: string; href: string }[]): Command =>
  (state, dispatch) => {
    if (!links.length) return false;
    const { from, to } = state.selection;
    const bits = links.flatMap(({ href, label }, i) => [...(i ? [paper.text("  ·  ")] : []), paper.text(label, [paper.mark("link", { href })])]);
    const tr = state.tr.replaceWith(from, to, Fragment.fromArray(bits)).removeStoredMark(marks.link!);
    dispatch?.(tr.scrollIntoView());
    return true;
  };
export const removeLink: Command = (state, dispatch) => {
  const { from, to, empty, $from } = state.selection;
  if (!empty) {
    dispatch?.(state.tr.removeMark(from, to, marks.link!));
    return true;
  }
  const elem = $from.parent.childAfter($from.parentOffset);
  if (!elem.node || !marks.link!.isInSet(elem.node.marks)) return false;
  const pos = $from.start() + elem.offset;
  dispatch?.(state.tr.removeMark(pos, pos + elem.node.nodeSize, marks.link!));
  return true;
};
export const goTo =
  (pos: number): Command =>
  (state, dispatch) => {
    dispatch?.(state.tr.setSelection(TextSelection.near(state.doc.resolve(pos))).scrollIntoView());
    return true;
  };
export function find(doc: Doc, query: string) {
  const matches: { from: number; to: number }[] = [];
  if (!query || query.length > 250) return matches;
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  doc.descendants((n, pos) => {
    if (matches.length >= 2000) return false;
    if (!n.isTextblock) return;
    for (const m of n.textBetween(0, n.content.size, "", "\n").matchAll(pattern)) {
      const from = pos + 1 + m.index!;
      matches.push({ from, to: from + m[0].length });
      if (matches.length >= 2000) break;
    }
    return false;
  });
  return matches;
}
type Setup = {
  root: HTMLElement;
  doc: Doc;
  changed: (state: EditorState) => void;
  warn: (message: string) => void;
  link: () => void;
  find: () => void;
};
export function editing(opts: Setup) {
  const type = nodes.list_item!;
  const paragraph = setBlockType(nodes.paragraph!);
  const plugins = [
    new Plugin({
      filterTransaction(tr) {
        if (!tr.docChanged) return true;
        try {
          checkDocument(tr.doc);
          return true;
        } catch (e) {
          opts.warn(e instanceof Error ? e.message : "Check the document size and formatting.");
          return false;
        }
      },
    }),
    history({ depth: 100 }),
    keymap({
      "Mod-b": toggleMark(marks.bold!),
      "Mod-i": toggleMark(marks.italic!),
      "Mod-u": toggleMark(marks.underline!),
      "Mod-k": () => {
        opts.link();
        return true;
      },
      "Mod-f": () => {
        opts.find();
        return true;
      },
      "Mod-z": undo,
      "Mod-y": redo,
      "Shift-Mod-z": redo,
      "Shift-Mod-7": list("ordered_list"),
      "Shift-Mod-8": list("bullet_list"),
      "Mod-Alt-0": paragraph,
      "Mod-Alt-1": setBlockType(nodes.heading!, { level: 1 }),
      "Mod-Alt-2": setBlockType(nodes.heading!, { level: 2 }),
      "Mod-Alt-3": setBlockType(nodes.heading!, { level: 3 }),
      "Mod-Enter": insert(paper.node("page_break")),
      "Shift-Enter": insert(paper.node("hard_break")),
      Enter: chainCommands(
        splitListItemKeepMarks(type),
        liftEmptyBlock,
        (state, dispatch) =>
          state.selection.$from.parent.content.size === 0 && state.selection.$from.parent.type === nodes.quote && paragraph(state, dispatch),
      ),
      Tab: chainCommands(goToNextCell(1), sinkListItem(type)),
      "Shift-Tab": chainCommands(goToNextCell(-1), liftListItem(type)),
    }),
    keymap(baseKeymap),
    gapCursor(),
    tableEditing(),
  ];
  const state = EditorState.create({ schema: paper, doc: opts.doc, plugins });
  const view = new EditorView(opts.root, {
    state,
    attributes: {
      class: "writer-page",
      role: "textbox",
      "aria-label": "Document body",
      "aria-multiline": "true",
      spellcheck: "true",
      "aria-describedby": "writer-hint",
    },
    dispatchTransaction(tr) {
      const next = view.state.apply(tr);
      if (view.state === next) return;
      view.updateState(next);
      if (tr.docChanged) opts.warn("");
      opts.changed(next);
    },
    handleDOMEvents: {
      // Never feed rich clipboard HTML to a browser parser. Fetching an image
      // during paste could otherwise disclose that the document is open.
      paste(v, e) {
        e.preventDefault();
        const text = e.clipboardData?.getData("text/plain");
        if (!text || text.length > rules.text) opts.warn("Paste up to 350,000 plain text characters or insert an image using Picture.");
        else v.pasteText(text);
        return true;
      },
      drop(_, e) {
        e.preventDefault();
        opts.warn("Use Picture for images, or paste text into the document.");
        return true;
      },
      dragover(_, e) {
        e.preventDefault();
        return true;
      },
      click(_, e) {
        if ((e.target as Element)?.closest("a")) {
          e.preventDefault();
          return true;
        }
        return false;
      },
    },
    transformPastedHTML: () => "",
  });
  return view;
}
