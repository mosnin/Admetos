import { afterEach, describe, expect, it, vi } from "vitest";
import { TabClipboard, type ClipboardItems } from "../src/pages/files/tab-clipboard";
import type { DriveAt } from "../src/client/port";
import type { DriveFolderView, DriveItem } from "../src/client/types";

const file = (id: string): DriveItem => ({
  id: "fil_" + id,
  versionId: "ver_" + id,
  name: "Private " + id + ".txt",
  sample: "File contents",
  kind: "document",
  app: "drive",
  sizeBytes: 13,
  by: { kind: "user", name: "Robin" },
  updatedAt: "2026-06-12T12:00:00Z",
  urn: ("urn:admetos:drive:file:fil_" + id) as DriveItem["urn"],
});
const one = { items: [file("first")], cut: false };
const two = { items: [file("second")], cut: true };
function result(value = one): DriveFolderView {
  return {
    items: value.items,
    folder: null,
    path: [],
    clipboard: {
      ticket: "aaaaaaaaaaaaaaaa." + (value.cut ? "d" : "c"),
      expires: Date.now() + 600000,
      cut: value.cut,
      count: value.items.length,
    },
  };
}
const done = () => new Promise<void>((resolve) => queueMicrotask(resolve));
function delayed() {
  let finish!: (r: DriveFolderView) => void;
  const pending = new Promise<DriveFolderView>((resolve) => {
    finish = resolve;
  });
  return { finish, pending };
}
function setup(drive: (at?: DriveAt) => Promise<DriveFolderView> = async () => result(), local = false) {
  let value: ClipboardItems | undefined;
  const messages: unknown[] = [];
  const channel: Pick<BroadcastChannel, "postMessage" | "close" | "onmessage"> = {
    postMessage: (data) => messages.push(data),
    close: vi.fn(),
    onmessage: null,
  };
  const send = (data: unknown) => channel.onmessage?.call(channel as BroadcastChannel, { data } as MessageEvent);
  const refresh = vi.fn();
  const board = new TabClipboard(
    local ? undefined : channel,
    { drive },
    (clip) => {
      value = clip;
    },
    refresh,
  );
  return { board, messages, send, refresh, value: () => value, channel };
}
afterEach(() => vi.useRealTimers());
describe("Files cross-tab clipboard", () => {
  it("keeps one in-panel copy when another tab cannot be reached", async () => {
    const request = vi.fn(async () => result());
    const a = setup(request, true);
    a.board.put(one);
    expect(await a.board.read(one)).toEqual(one.items);
    a.board.put(undefined);
    expect(a.value()).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });
  it("shares only an opaque receipt and ignores an earlier response that arrives after Cut", async () => {
    const first = delayed();
    const drive = vi.fn().mockReturnValueOnce(first.pending).mockResolvedValue(result(two));
    const a = setup(drive);
    a.board.put(one);
    a.board.put(two);
    await done();
    first.finish(result());
    await done();
    const data = JSON.stringify(a.messages);
    expect(data).toContain(result(two).clipboard!.ticket);
    expect(data).not.toContain(result().clipboard!.ticket);
    expect(data).not.toMatch(/Private|fil_|ver_|Robin|File contents/);
    expect(JSON.stringify(drive.mock.calls)).not.toMatch(/Private|Robin|File contents/);
    const b = setup(async () => result(two));
    for (const msg of [...a.messages].reverse()) b.send(msg);
    expect(b.value()).toMatchObject({ items: [], cut: true });
    expect(await b.board.read(b.value()!)).toEqual(two.items);
    b.board.close();
    expect(b.channel.close).toHaveBeenCalledOnce();
  });
  it("does not reveal a late paste after clearing, and completing an older move cannot replace a newer choice", async () => {
    const paste = delayed();
    const a = setup();
    const b = setup(() => paste.pending);
    a.board.put(one);
    await done();
    b.send(a.messages.at(-1));
    const old = b.value()!;
    const resolving = b.board.read(old);
    a.board.put(undefined);
    b.send(a.messages.at(-1));
    paste.finish(result());
    expect(await resolving).toBeUndefined();
    b.board.put(two);
    b.board.put(undefined, old);
    expect(b.value()).toBe(two);
  });
  it("expires a remote offer, rejects incomplete data and cannot reintroduce a cleared choice", async () => {
    vi.useFakeTimers();
    const a = setup();
    const b = setup();
    a.board.put(one);
    await Promise.resolve();
    const message = a.messages.at(-1) as { offer: object };
    b.send({ ...message, offer: { ...message.offer, count: 101 } });
    b.send({ ...message, stamp: "broken" });
    expect(b.value()).toBeUndefined();
    b.send(message);
    expect(b.value()?.remote?.count).toBe(1);
    vi.advanceTimersByTime(600001);
    expect(b.value()).toBeUndefined();
    b.send(message);
    expect(b.value()).toBeUndefined();
    expect(a.value()).toEqual(one);
    a.board.put(one);
    await Promise.resolve();
    const next = a.messages.at(-1);
    a.board.put(undefined);
    b.send(a.messages.at(-1));
    b.send(next);
    expect(b.value()).toBeUndefined();
  });
  it("keeps large selections local and refuses to interpret a cut as a copy", async () => {
    const a = setup();
    const many = { items: Array.from({ length: 101 }, (_, i) => file(String(i))), cut: false };
    a.board.put(many);
    expect((await a.board.read(many))?.length).toBe(101);
    expect(JSON.stringify(a.messages)).not.toContain("ticket");
    a.board.put(one);
    await done();
    const b = setup(async () => result(two));
    b.send(a.messages.at(-1));
    await expect(b.board.read(b.value()!)).rejects.toThrow();
    b.board.close();
  });
});
