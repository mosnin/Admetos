import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { Plugin, type EditorState } from "prosemirror-state";
import { Step } from "prosemirror-transform";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { CoeditBatch, Coeditor } from "@admetos/contracts";
import { paper, checkDocument } from "../writer/model";
import { peerColor, type Dispute, type Offer, type SharedEditor } from "./channel";

function checkStep(input: unknown) {
  if (!input || typeof input !== "object") throw Error();
  const step = input as Record<string, unknown>;
  if (!["replace", "replaceAround", "addMark", "removeMark", "addNodeMark", "removeNodeMark", "attr"].includes(String(step.stepType)))
    throw Error();
  for (const key of ["from", "to", "gapFrom", "gapTo", "insert", "pos"]) {
    const value = step[key];
    if (value !== undefined && (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 1000000)) throw Error();
  }
  if (step.attr !== undefined && !(typeof step.attr === "string" && /^(align|size|level|alt|src)$/.test(step.attr))) throw Error();
  let left = 50000;
  function safe(value: unknown, depth: number) {
    if (--left < 0 || depth > 44) throw Error();
    if (!value || typeof value !== "object") return;
    for (const [key, v] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw Error();
      if ((key === "openStart" || key === "openEnd") && (!Number.isSafeInteger(v) || v < 0 || v > 16)) throw Error();
      safe(v, depth + 1);
    }
  }
  safe(step, 0);
  return Step.fromJSON(paper, step);
}
export function incomingDocument(state: EditorState, batches: CoeditBatch[], tab: string) {
  const steps: Step[] = [],
    tabs: string[] = [];
  let local = 0;
  const send = sendableSteps(state);
  for (const b of batches) {
    const raw: unknown = JSON.parse(b.edit);
    if (!Array.isArray(raw) || !raw.length || raw.length > 4096 || steps.length + raw.length > 16384) throw Error();
    if (b.tab === tab) {
      if (steps.length || !send || JSON.stringify(send.steps.slice(0, raw.length).map((s) => s.toJSON())) !== b.edit) throw Error();
      local = raw.length;
    }
    for (const item of raw) {
      steps.push(checkStep(item));
      tabs.push(b.tab);
    }
  }
  const incoming = receiveTransaction(state, steps, tabs, { mapSelectionBackward: true });
  checkDocument(incoming.doc);
  const next = state.apply(incoming);
  // A native filter may have refused the transaction. Never advance the
  // network clock unless the editor reached this exact operation count.
  if (getVersion(next) !== getVersion(state) + steps.length) throw Error();
  const left = sendableSteps(next)?.steps.length ?? 0;
  return { next, lost: Math.max(0, (send?.steps.length ?? 0) - local - left) };
}

type Cursor = { tab: string; name: string; anchor: number; head: number };
function readCursors(view: EditorView, peers: Coeditor[], name: (id: string) => string): Cursor[] {
  return peers.flatMap((p) => {
    const place = p.place;
    return place?.kind === "document" && place.anchor <= view.state.doc.content.size && place.head <= view.state.doc.content.size
      ? [{ tab: p.tab, name: name(p.user), head: place.head, anchor: place.anchor }]
      : [];
  });
}
// The caret layer is a sibling of the editable DOM. Firefox can place
// Control+Home inside a non-editable inline widget and drop the next input.
function cursors() {
  const plugin: Plugin<Cursor[]> = new Plugin<Cursor[]>({
    state: {
      init: () => [],
      apply(tr, old) {
        const value: Cursor[] | undefined = tr.getMeta(plugin);
        if (value) return value;
        return tr.docChanged ? old.map((p) => ({ ...p, anchor: tr.mapping.map(p.anchor), head: tr.mapping.map(p.head) })) : old;
      },
    },
    props: {
      decorations(state): DecorationSet {
        const ranges = (plugin.getState(state) ?? []).filter((p) => p.head !== p.anchor);
        return DecorationSet.create(
          state.doc,
          ranges.map((p) =>
            Decoration.inline(Math.min(p.anchor, p.head), Math.max(p.anchor, p.head), { style: "background:" + peerColor(p.tab) + "27" }),
          ),
        );
      },
    },
    view(view) {
      const mount = view.dom.parentElement!;
      const layer = document.createElement("div");
      layer.className = "files-coedit-layer";
      layer.setAttribute("aria-hidden", "true");
      mount.append(layer);
      let frame = 0;
      const render = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (view.isDestroyed || !layer.isConnected) return;
          const rect = layer.getBoundingClientRect();
          const next: HTMLSpanElement[] = [];
          for (const p of plugin.getState(view.state) ?? []) {
            if (p.head > view.state.doc.content.size) continue;
            const at = view.coordsAtPos(p.head);
            const span = document.createElement("span");
            span.className = "files-coedit-caret";
            span.style.setProperty("--caret", peerColor(p.tab));
            span.style.left = at.left - rect.left + "px";
            span.style.top = at.top - rect.top + "px";
            span.style.height = Math.max(10, Math.min(at.bottom - at.top, 60)) + "px";
            span.dataset.editor = p.name;
            span.dataset.edge = String(at.left > rect.right - 145);
            next.push(span);
          }
          layer.replaceChildren(...next);
        });
      };
      const size = new ResizeObserver(render);
      size.observe(view.dom);
      size.observe(mount);
      view.dom.addEventListener("load", render, true);
      render();
      return {
        update(v, prev) {
          if (v.state.doc !== prev.doc || plugin.getState(v.state) !== plugin.getState(prev)) render();
        },
        destroy() {
          size.disconnect();
          cancelAnimationFrame(frame);
          view.dom.removeEventListener("load", render, true);
          layer.remove();
        },
      };
    },
  });
  return plugin;
}

export class DocumentEditor implements SharedEditor {
  readonly kind = "document";
  private tab = "";
  private name = (id: string) => id;
  private plugins: Plugin[] = [];
  private painted = "";
  private readonly cursors = cursors();
  private get view() {
    const v = this.mounted;
    if (!v || v.isDestroyed) throw Error();
    return v;
  }
  private mounted: EditorView | null = null;
  constructor(private set: (state: EditorState) => void) {}
  mount(view: EditorView | null) {
    this.mounted = view;
  }
  connect(tab: string, change: () => void, names: (id: string) => string) {
    this.tab = tab;
    this.name = names;
    const { state } = this.view;
    this.plugins = [
      collab({ clientID: tab }),
      this.cursors,
      new Plugin({
        view: () => ({
          update: (v, prev) => {
            if (v.state.doc !== prev.doc && sendableSteps(v.state)) change();
          },
        }),
      }),
    ];
    const next = state.reconfigure({ plugins: [...state.plugins, ...this.plugins] });
    this.view.updateState(next);
    this.set(next);
  }
  disconnect() {
    const v = this.mounted;
    if (!v || v.isDestroyed || !this.plugins.length) return;
    const next = v.state.reconfigure({ plugins: v.state.plugins.filter((p) => !this.plugins.includes(p)) });
    this.plugins = [];
    v.updateState(next);
    this.set(next);
  }
  offer(): Offer {
    const { state, composing } = this.view;
    if (composing) return { pending: true, warning: "Finish composing this text to sync it." };
    const { anchor, head } = state.selection;
    const pending = sendableSteps(state);
    return {
      place: { kind: this.kind, anchor, head },
      pending: false,
      ...(pending ? { edit: JSON.stringify(pending.steps.map((s) => s.toJSON())) } : {}),
    };
  }
  receive(batches: CoeditBatch[], peers: Coeditor[]): Dispute | undefined {
    const v = this.view;
    if (batches.length) {
      const { next, lost } = incomingDocument(v.state, batches, this.tab);
      const commit = () => {
        this.painted = "";
        v.updateState(next);
        this.set(next);
      };
      if (lost) {
        return {
          count: lost,
          sample: [{ label: "An edited section was removed", mine: "Local edits still in this tab", shared: "Shared text after deletion" }],
          canKeep: false,
          choose: commit,
        };
      }
      commit();
    }
    if (!sendableSteps(v.state)) {
      const sig = JSON.stringify(peers.map((p) => [p.tab, p.place, this.name(p.user)]));
      if (sig !== this.painted) {
        this.painted = sig;
        v.dispatch(v.state.tr.setMeta(this.cursors, readCursors(v, peers, this.name)).setMeta("addToHistory", false));
      }
    }
    return;
  }
}
