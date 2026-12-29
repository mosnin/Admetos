import { describe, it, expect, vi, afterEach } from "vitest";
import { EditorState } from "prosemirror-state";
import { collab, sendableSteps } from "prosemirror-collab";
import { ClientError, type AdmetosClient } from "../src/client/port";
import { paper, paragraph } from "../src/pages/files/writer/model";
import { emptySheet, parseBook, type Book } from "../src/pages/files/workbook/model";
import { docData, layout, type Deck } from "../src/pages/files/slides/model";
import { changes, applyChanges, reconcile, StructuredEditor } from "../src/pages/files/coedit/structure";
import { incomingDocument } from "../src/pages/files/coedit/document";
import { COEDIT_MAX_EDIT } from "@admetos/contracts";
import { MAX_EDIT_BYTES, OfficeChannel, type CoeditState } from "../src/pages/files/coedit/channel";

const sheet = (...inputs: string[]): Book => ({
  version: 1,
  tabs: [{ ...emptySheet(), cells: Object.fromEntries(inputs.map((input, i) => [i, { input }])) }],
});
const slide = (): Deck => ({ version: 1, slides: [layout("cover"), layout("numbers")] });
const serialize = (state: EditorState) => JSON.stringify(sendableSteps(state)!.steps.map((s) => s.toJSON()));
const open = (tab: string) =>
  EditorState.create({ doc: paper.node("doc", null, [paragraph("abcdef")]), plugins: [collab({ clientID: tab })] });
const add = (s: EditorState, value: string, pos: number) => s.apply(s.tr.insertText(value, pos));
describe("native co-authoring", () => {
  it("limits edits to the same byte count as the server", () => {
    expect(MAX_EDIT_BYTES).toBe(COEDIT_MAX_EDIT);
  });
  it("rebases text and acknowledges a prefix without losing more recent typing", () => {
    const a = add(open("a"), "first", 2),
      b = add(open("b"), "second", 5);
    const first = { tab: "a", edit: serialize(a) };
    const after = incomingDocument(add(a, "last", 10), [first], "a");
    expect(after.lost).toBe(0);
    const remote = incomingDocument(b, [first], "b");
    const second = { tab: "b", edit: serialize(remote.next) };
    const merged = incomingDocument(after.next, [second], "a");
    const third = { tab: "a", edit: serialize(merged.next) };
    const done = incomingDocument(remote.next, [second, third], "b");
    expect(merged.next.doc.eq(done.next.doc)).toBe(true);
    expect(merged.next.doc.textContent).toContain("last");
    expect(merged.next.doc.textContent).toContain("second");
    expect(sendableSteps(done.next)).toBeNull();
  });
  it("requires a review if another editor's deletion discards pending edits", () => {
    const b = add(open("b"), "Keep me", 4);
    const removed = open("a").tr.delete(2, 6);
    const next = incomingDocument(b, [{ tab: "a", edit: JSON.stringify(removed.steps.map((s) => s.toJSON())) }], "b");
    expect(next.lost).toBeGreaterThan(0);
    expect(b.doc.textContent).toContain("Keep me");
  });
  it("rejects a remote image, unsafe link, invalid positions, unknown step and forged acknowledgement before display", () => {
    const s = add(open("me"), "ok", 1);
    for (const row of [
      {
        stepType: "replace",
        from: 0,
        to: 0,
        slice: { content: [{ type: "figure", attrs: { src: "https://example.invalid/track", alt: "Test" } }] },
      },
      { stepType: "addMark", from: 1, to: 3, mark: { type: "link", attrs: { href: "javascript:alert(1)" } } },
      { stepType: "replace", from: -1, to: 3 },
      { stepType: "unknown" },
    ])
      expect(() => incomingDocument(s, [{ tab: "remote", edit: JSON.stringify([row]) }], "me")).toThrow();
    expect(() => incomingDocument(s, [{ tab: "me", edit: serialize(add(open("me"), "oops", 1)) }], "me")).toThrow();
    expect(s.doc.textContent).toBe("okabcdef");
  });
  it("merges disjoint cells, including a deletion, while keeping the choice scoped to overlapping values", () => {
    const base = sheet("A", "B", "C", "D"),
      local = sheet("Q", "B", "E"),
      remote = sheet("R", "X", "C", "D");
    const off = reconcile(base, local, remote);
    expect(off.rows).toEqual([{ label: "Data · A1", mine: "Q", shared: "R" }]);
    expect(off.value).toEqual(sheet("R", "X", "E"));
    const choice = reconcile(base, local, remote, true);
    expect(choice.value).toEqual(sheet("Q", "X", "E"));
    const patch = changes(remote, choice.value as Book);
    expect(applyChanges(remote, JSON.stringify(patch), parseBook)).toEqual(choice.value);
    expect(base).toEqual(sheet("A", "B", "C", "D"));
  });
  it("never applies a local title to a reordered slide or an unrelated object", () => {
    const base = slide(),
      updated = structuredClone(base),
      moved = structuredClone(base);
    updated.slides[0]!.notes = "Keep with cover";
    moved.slides.reverse();
    const diff = reconcile(base, updated, moved);
    expect(diff.count).toBe(1);
    expect(diff.value).toEqual(moved);
    expect(reconcile(base, updated, moved, true).value).toEqual(updated);
    const shape = structuredClone(base),
      local = structuredClone(base);
    local.slides[0]!.layers[0]!.x++;
    shape.slides[0]!.layers.reverse();
    expect(reconcile(base, local, shape).count).toBe(1);
    expect(applyChanges(base, JSON.stringify(changes(base, moved)), docData)).toEqual(moved);
  });
  it("bounds paths, restricts writable keys and runs native validation at every recipient", () => {
    const base = sheet("A");
    for (const raw of [
      [[["tabs", "__proto__", "constructor"], "yes"]],
      [[["tabs", 0, "cells", "__proto__"], { input: "yes" }]],
      [[["tabs", 0, "cells", "123456789"], { input: "yes" }]],
      [[["tabs", 0, "cells", "0"], { input: '=WEBSERVICE("https://example.invalid")' }]],
      [[["tabs", 0, "cells", "0"], { input: "test", onclick: "do something" }]],
      [[["tabs", 4, "rows"], 2]],
      [[["tabs"]]],
    ])
      expect(() => applyChanges(base, JSON.stringify(raw), parseBook)).toThrow();
    const link = [[["slides", 0, "layers", 0], { kind: "image", src: "https://example.invalid", x: 1, y: 1, w: 12, h: 12, alt: "Test" }]];
    expect(() => applyChanges(slide(), JSON.stringify(link), docData)).toThrow();
    expect(base).toEqual(sheet("A"));
  });
});

describe("editor channel", () => {
  afterEach(() => vi.useRealTimers());
  it("retries an unknown acknowledgement with its original content and then sends later input", async () => {
    vi.useFakeTimers();
    const adapter = new StructuredEditor(sheet("A"), parseBook);
    const status: CoeditState[] = [];
    const sent: string[] = [];
    const calls = vi.fn(async (a: { op: string; edit?: string; at: number }) => {
      if (a.op === "coLeave") return { ok: true };
      if (a.edit && sent.push(a.edit) === 1) throw new ClientError("offline");
      return {
        state: "open",
        peers: [],
        at: a.at + (a.edit ? 1 : 0),
        more: false,
        publishing: false,
        batches: a.edit ? [{ tab: "a", edit: a.edit }] : [],
      };
    });
    const channel = new OfficeChannel(
      { files: calls as unknown as AdmetosClient["files"] },
      { id: "f", version: "v" },
      { tab: "a", ticket: "ticket" },
      adapter,
      (s) => status.push(s),
      () => "User",
    );
    const edit = (v: string) =>
      adapter.observe(
        sheet(v),
        { kind: "workbook", sheet: 0, row: 0, column: 0 },
        () => {},
        () => {},
      );
    channel.start();
    await vi.advanceTimersByTimeAsync(10);
    edit("B");
    await vi.advanceTimersByTimeAsync(200);
    expect(status.at(-1)?.phase).toBe("offline");
    edit("C");
    await vi.advanceTimersByTimeAsync(1300);
    expect(sent).toHaveLength(3);
    expect(sent[0]).toEqual(sent[1]);
    expect(sent[2]).toContain('"C"');
    expect(status.at(-1)).toMatchObject({ phase: "online", at: 2, local: false });
    channel.close();
    const n = calls.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60000);
    expect(calls.mock.calls.length).toBe(n);
  });
});
