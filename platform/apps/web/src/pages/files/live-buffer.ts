import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import { defaultKeymap, history, historyKeymap, redo, undo, undoDepth, redoDepth } from "@codemirror/commands";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { openSearchPanel, searchKeymap } from "@codemirror/search";
import { ChangeDesc, ChangeSet, Compartment, EditorState, StateEffect, StateField, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType, drawSelection } from "@codemirror/view";
import type { LiveReplies, Peer } from "@admetos/contracts";
import { ClientError, type AdmetosClient } from "../../client/port";
import { retainedRange, validSource, type SourceRange } from "./source-selection";
import { markdownEdit, type Format } from "./markdown";

type Ref = { id: string; version: string };
type Phase = "online" | "offline" | "closing" | "changed" | "closed" | "denied" | "invalid" | "publishing";
export type SessionStatus = {
  revision: number;
  phase: Phase;
  peers: Peer[];
  dirty: boolean;
  local: boolean;
  canUndo: boolean;
  canRedo: boolean;
};
export const colour = (tab: string) => ["#b9482a", "#007775", "#3456c7", "#8b47c6", "#b32b72", "#156a9b"][parseInt(tab.slice(0, 4), 16) % 6]!;
class Caret extends WidgetType {
  constructor(
    readonly tab: string,
    readonly label: string,
  ) {
    super();
  }
  override eq(other: Caret) {
    return this.tab === other.tab && this.label === other.label;
  }
  toDOM() {
    const mark = document.createElement("span");
    mark.className = "files-live-caret";
    mark.style.setProperty("--caret", colour(this.tab));
    mark.setAttribute("aria-hidden", "true");
    mark.title = this.label;
    const name = document.createElement("span");
    name.dataset.name = this.label;
    mark.append(name);
    return mark;
  }
}
const paint = StateEffect.define<DecorationSet>();
const cursors = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(paint)) return e.value;
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});
const editable = new Compartment();
const setEditing = (yes: boolean) => [EditorView.editable.of(yes), EditorState.readOnly.of(!yes)];
const errors = new Set(["not_found", "unauthenticated", "forbidden"]);
/** One request at a time. Unknown acknowledgements are safe to repeat.
 * CodeMirror maps unsent writes, history and local selections through every
 * concurrent transaction, including a delayed response after reconnection. */
export class LiveBuffer {
  readonly view: EditorView;
  private timer: number | undefined;
  private busy = false;
  private peers: Peer[] = [];
  private phase: Phase = "online";
  private stopped = false;
  private pending = false;
  private dirty = false;
  private disabled = false;
  private painted = "";
  private ended = false;
  private failures = 0;
  private positions: ChangeDesc | undefined;
  constructor(
    private client: AdmetosClient,
    private ref: Ref,
    private session: LiveReplies["liveJoin"],
    parent: HTMLElement,
    markdownMode: boolean,
    private notify: (s: SessionStatus) => void,
    private author: (id: string) => string,
    private command: () => void,
  ) {
    this.positions = session.positions ? ChangeDesc.fromJSON(session.positions)
      : session.at === 0 ? ChangeSet.empty(session.text.length).desc : undefined;
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: session.text,
        extensions: [
          collab({ startVersion: session.at, clientID: session.tab }),
          history(),
          cursors,
          editable.of(setEditing(true)),
          drawSelection(),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": "Shared text", spellcheck: "true", autocapitalize: "sentences" }),
          markdownMode ? syntaxHighlighting(defaultHighlightStyle) : [],
          keymap.of([
            {
              key: "Mod-s",
              run: () => {
                this.command();
                return true;
              },
            },
            ...(markdownMode
              ? (["bold", "italic", "link"] as const).map((key, i) => ({
                  key: "Mod-" + ["b", "i", "k"][i],
                  run: () => {
                    this.format(key);
                    return true;
                  },
                }))
              : []),
            ...historyKeymap,
            ...searchKeymap,
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged && !u.selectionSet) return;
            if (u.docChanged) {
              if (this.positions) {
                const mapped = this.positions.composeDesc(u.changes.desc);
                this.positions = mapped.toJSON().length <= 16384 ? mapped : undefined;
              }
              this.emit();
            }
            this.schedule(u.docChanged ? 130 : 260);
          }),
        ],
      }),
    });
    this.view.focus();
    if (markdownMode)
      void import("@codemirror/lang-markdown")
        .then(({ markdown }) => {
          if (!this.stopped) this.view.dispatch({ effects: StateEffect.appendConfig.of(markdown()) });
        })
        .catch(() => {
          /* Keyboard and source editing also work without syntax colours. */
        });
    this.showPeers(session.peers);
    this.emit();
    this.schedule(30);
    window.addEventListener("offline", this.disconnect);
    window.addEventListener("online", this.reconnect);
    document.addEventListener("visibilitychange", this.reconnect);
    window.addEventListener("beforeunload", this.warn);
  }
  private disconnect = () => {
    if (!this.stopped && !this.ended && this.phase !== "publishing") {
      this.phase = "offline";
      this.emit();
    }
  };
  private reconnect = () => this.schedule(30);
  private warn = (e: BeforeUnloadEvent) => {
    if (this.dirty && !this.stopped && this.phase !== "denied") {
      e.preventDefault();
      e.returnValue = "";
    }
  };
  private emit() {
    if (this.stopped) return;
    const state = this.view.state;
    this.pending = sendableUpdates(state).length > 0;
    this.dirty = this.pending || getSyncedVersion(state) > 0;
    this.notify({
      revision: getSyncedVersion(state),
      phase: this.phase,
      peers: this.peers,
      local: this.pending,
      dirty: this.dirty,
      canUndo: !!undoDepth(state),
      canRedo: !!redoDepth(state),
    });
  }
  get revision() {
    return getSyncedVersion(this.view.state);
  }
  get text() {
    return this.view.state.doc.toString();
  }
  // Only unchanged text has a location on the immutable, visible revision.
  // Never store an editor's uncommitted words in a public comment anchor.
  sourceSelection(): SourceRange | "empty" | "changed" | "length" {
    const { from, to } = this.view.state.selection.main;
    if (from === to || !this.view.state.sliceDoc(from, to).trim()) return "empty";
    if (!validSource(this.text, { from, to })) return "length";
    return retainedRange(this.positions?.invertedDesc, { from, to }) ?? "changed";
  }
  reveal(source: SourceRange) {
    if (this.stopped) return false;
    const range = retainedRange(this.positions, source);
    if (!range || !validSource(this.text, range)) return false;
    this.view.dispatch({
      selection: { anchor: range.from, head: range.to },
      effects: EditorView.scrollIntoView(range.from, { y: "center" }),
      userEvent: "select",
    });
    this.view.focus();
    return true;
  }
  focus() {
    this.view.focus();
  }
  private disable(value: boolean) {
    if (this.disabled === value || this.stopped) return;
    this.disabled = value;
    this.view.dispatch({ effects: editable.reconfigure(setEditing(!value)) });
  }
  format(key: Format | "undo" | "redo" | "find") {
    const v = this.view;
    if (key === "find") {
      openSearchPanel(v);
      return;
    }
    if (this.disabled || this.stopped) return;
    v.focus();
    if (key === "undo" || key === "redo") {
      (key === "undo" ? undo : redo)(v);
      return;
    }
    const r = v.state.selection.main;
    const { from, to, value, selection } = markdownEdit(key, v.state.doc.toString(), r.from, r.to);
    v.dispatch({
      changes: { from, to, insert: value },
      selection: { anchor: selection[0], head: selection[1] },
      scrollIntoView: true,
      userEvent: "input.format",
    });
  }
  private showPeers(peers: Peer[]) {
    this.peers = peers;
    const ranges: Range<Decoration>[] = [];
    const awaiting = sendableUpdates(this.view.state);
    const key = JSON.stringify(peers.map((p) => [p, this.author(p.user)]));
    if (!awaiting.length && key === this.painted) return;
    this.painted = awaiting.length ? "" : key;
    for (const peer of peers) {
      if (!peer.selection) continue;
      let { anchor, head } = peer.selection;
      for (const u of awaiting) {
        anchor = u.changes.mapPos(anchor, 1);
        head = u.changes.mapPos(head, 1);
      }
      ranges.push(Decoration.widget({ widget: new Caret(peer.tab, this.author(peer.user)), side: 1 }).range(head));
      if (anchor !== head)
        ranges.push(
          Decoration.mark({ attributes: { style: "background-color:" + colour(peer.tab) + "31" } }).range(
            Math.min(anchor, head),
            Math.max(anchor, head),
          ),
        );
    }
    this.view.dispatch({ effects: paint.of(Decoration.set(ranges, true)) });
  }
  private schedule(delay: number) {
    if (this.stopped || this.busy || this.ended) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.poll(), delay);
  }
  private end(reason: Phase) {
    this.phase = reason;
    this.ended = true;
    this.disable(true);
    this.showPeers([]);
    this.emit();
  }
  private error(err: unknown) {
    if (err instanceof ClientError) {
      if (errors.has(err.code)) {
        this.end("denied");
        return;
      }
      if (err.code === "conflict") {
        this.end("closed");
        return;
      }
      if (["too_large", "invalid", "blocked"].includes(err.code)) {
        this.end("invalid");
        return;
      }
    }
    this.failures++;
    this.phase = "offline";
    this.emit();
  }
  private async poll() {
    if (this.busy || this.stopped || this.ended) return;
    if (!navigator.onLine) {
      this.disconnect();
      this.schedule(3000);
      return;
    }
    if (this.view.composing) {
      this.schedule(150);
      return;
    }
    this.busy = true;
    let delay = document.hidden ? 6000 : 950;
    try {
      const state = this.view.state;
      const at = getSyncedVersion(state);
      const { anchor, head } = state.selection.main;
      const awaiting = sendableUpdates(state);
      const changes: string[] = [];
      let size = 0;
      for (const u of awaiting.slice(0, 64)) {
        const change = JSON.stringify(u.changes.toJSON());
        if (changes.length && size + change.length > 256 * 1024) break;
        size += change.length;
        changes.push(change);
      }
      const response = await this.client.files({
        op: "liveSync",
        ...this.ref,
        ticket: this.session.ticket,
        at,
        changes,
        ...(changes.length === awaiting.length ? { selection: { anchor, head } } : {}),
      });
      if (this.stopped) return;
      this.failures = 0;
      if (response.state !== "open") {
        this.end(response.state);
        return;
      }
      if (response.at !== at + response.updates.length) {
        this.end("closed");
        return;
      }
      if (response.updates.length) {
        this.view.dispatch(
          receiveUpdates(
            this.view.state,
            response.updates.map((u) => ({ clientID: u.tab, changes: ChangeSet.fromJSON(JSON.parse(u.change)) })),
          ),
        );
      }
      this.phase = response.publishing ? "closing" : "online";
      this.disable(response.publishing);
      this.showPeers(response.peers);
      this.emit();
      if (!response.publishing && (this.pending || response.more)) delay = 25;
    } catch (e) {
      if (!this.stopped) {
        this.error(e);
        delay = Math.min(10000, 750 * 2 ** Math.min(4, this.failures));
      }
    } finally {
      this.busy = false;
      this.schedule(delay);
    }
  }
  async publish(revision: number) {
    if (this.busy && this.phase === "online")
      await new Promise<void>((resolve) => {
        let ticks = 0;
        const id = window.setInterval(() => {
          if (!this.busy || this.stopped || ++ticks > 50) {
            window.clearInterval(id);
            resolve();
          }
        }, 25);
      });
    if (this.stopped || revision !== this.revision) return false;
    if (this.busy || this.ended || this.stopped || this.phase !== "online" || !navigator.onLine || sendableUpdates(this.view.state).length)
      return false;
    window.clearTimeout(this.timer);
    this.busy = true;
    this.phase = "publishing";
    this.disable(true);
    this.emit();
    try {
      await this.client.files({ op: "livePublish", ...this.ref, ticket: this.session.ticket, at: getSyncedVersion(this.view.state) });
      this.end("changed");
      this.dirty = false;
      return true;
    } catch (err) {
      if (err instanceof ClientError && errors.has(err.code)) this.end("denied");
      else {
        this.phase = "online";
        this.disable(false);
        this.emit();
      }
      throw err;
    } finally {
      this.busy = false;
      this.schedule(0);
    }
  }
  destroy() {
    this.stopped = true;
    window.clearTimeout(this.timer);
    window.removeEventListener("online", this.reconnect);
    window.removeEventListener("offline", this.disconnect);
    document.removeEventListener("visibilitychange", this.reconnect);
    window.removeEventListener("beforeunload", this.warn);
    this.view.destroy();
    void this.client.files({ op: "liveLeave", ...this.ref, ticket: this.session.ticket }).catch(() => {});
  }
}
