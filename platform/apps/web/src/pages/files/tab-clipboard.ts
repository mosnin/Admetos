import { useLayoutEffect, useRef, useState } from "react";
import type { AdmetosClient } from "../../client/port";
import type { DriveItem, FileClipboardOffer } from "../../client/types";

export type ClipboardItems = { items: DriveItem[]; cut: boolean; remote?: FileClipboardOffer };
type Local = { items: DriveItem[]; cut: boolean };
type Update = { type: "change"; time: number; stamp: string; offer?: FileClipboardOffer };
type Channel = Pick<BroadcastChannel, "close" | "postMessage" | "onmessage">;
const lifetime = 600000;
const valid = (x: unknown, now: number): x is Update => {
  if (!x || typeof x !== "object") return false;
  const m = x as Update;
  if (Object.keys(x).some((key) => !["type", "time", "stamp", "offer"].includes(key))) return false;
  if (m.type !== "change" || !Number.isSafeInteger(m.time) || m.time > now + 10000 || m.time + lifetime <= now) return false;
  if (typeof m.stamp !== "string" || !/^[0-9a-f-]{36}$/.test(m.stamp)) return false;
  const offer = m.offer;
  return (
    offer === undefined ||
    (!!offer &&
      Object.keys(offer).every((key) => ["count", "ticket", "cut", "expires"].includes(key)) &&
      Number.isInteger(offer.count) &&
      offer.count > 0 &&
      offer.count <= 100 &&
      typeof offer.cut === "boolean" &&
      Number.isSafeInteger(offer.expires) &&
      typeof offer.ticket === "string" &&
      offer.ticket.length < 32768 &&
      /^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/.test(offer.ticket))
  );
};
function later(a: Update, b?: Update) {
  if (!b) return true;
  if (a.time !== b.time) return a.time > b.time;
  if (a.stamp !== b.stamp) return a.stamp > b.stamp;
  // A local copy first clears the old value, then publishes a sealed
  // reference. Out-of-order replies must not overwrite a later decision.
  return !!a.offer && !b.offer;
}
const refs = (items: DriveItem[]) =>
  items.map((item) => ({
    id: item.id,
    modified: Date.parse(item.updatedAt),
    version: item.kind === "folder" ? null : (item.versionId ?? null),
  }));

/** Exchanging a sealed reference discloses no names or file content. The
 * other tab must ask the server for a fresh listing before it can review
 * any operation. Keep it in memory and out of URLs and the system clipboard. */
export class TabClipboard {
  private value?: ClipboardItems;
  private latest?: Update;
  private expiry?: ReturnType<typeof setTimeout>;
  private closed = false;
  private lastRefresh = -Infinity;
  constructor(
    private channel: Channel | undefined,
    private client: Pick<AdmetosClient, "drive">,
    private change: (value?: ClipboardItems) => void,
    private refresh: () => void,
    private advertise: (until?: number) => void = () => {},
  ) {
    if (!channel) return;
    channel.onmessage = ({ data }) => {
      const now = Date.now();
      if (this.closed) return;
      if (data === "hello") {
        if (this.latest && valid(this.latest, now)) this.send(this.latest);
      } else if (data === "refresh") {
        if (now - this.lastRefresh < 500) return;
        this.lastRefresh = now;
        this.refresh();
      } else if (valid(data, now) && later(data, this.latest)) {
        this.latest = data;
        clearTimeout(this.expiry);
        this.advertise();
        this.set(data.offer ? { items: [], cut: data.offer.cut, remote: data.offer } : undefined);
        if (data.offer)
          this.expiry = setTimeout(
            () => {
              if (!this.closed && this.latest === data && this.value?.remote) {
                this.latest = undefined;
                this.set(undefined);
              }
            },
            data.time + lifetime - now,
          );
      }
    };
    this.send("hello");
  }
  private send(value: Update | "refresh" | "hello") {
    try {
      if (!this.closed) this.channel?.postMessage(value);
    } catch {
      // A closing or partitioned browser still supports in-panel paste.
    }
  }
  private set(value?: ClipboardItems) {
    this.value = value;
    this.change(value);
  }
  current(value: ClipboardItems) {
    return !this.closed && value === this.value;
  }
  put(next?: Local, expected?: ClipboardItems) {
    if (this.closed || (expected && expected !== this.value)) return;
    clearTimeout(this.expiry);
    this.set(next);
    this.advertise();
    if (!this.channel) return;
    const marker: Update = {
      type: "change",
      time: Math.max(Date.now(), (this.latest?.time ?? 0) + 1),
      stamp: crypto.randomUUID(),
    };
    this.latest = marker;
    this.send(marker);
    if (!next || !next.items.length || next.items.length > 100) return;
    const items = refs(next.items);
    if (items.some((r) => !Number.isSafeInteger(r.modified) || (r.id.startsWith("fil_") && !r.version))) return;
    void this.client
      .drive({ selection: { op: "clipboard", items, cut: next.cut } })
      .then(({ clipboard }) => {
        if (this.closed || this.latest !== marker || !clipboard || clipboard.count !== next.items.length || clipboard.cut !== next.cut)
          return;
        const ready = { ...marker, offer: clipboard };
        if (!valid(ready, Date.now())) return;
        this.latest = ready;
        const until = marker.time + lifetime;
        this.advertise(until);
        this.expiry = setTimeout(() => {
          if (!this.closed && this.latest === ready) {
            this.latest = undefined;
            this.advertise();
          }
        }, until - Date.now());
        this.send(ready);
      })
      .catch(() => {
        // Local paste still works when the origin is unavailable or access
        // changed while copying. No stale reference is published.
      });
  }
  async read(value: ClipboardItems) {
    if (!this.current(value)) return;
    if (!value.remote) return value.items;
    const { ticket, count, cut } = value.remote;
    const { items, clipboard } = await this.client.drive({ selection: { op: "paste", ticket } });
    if (!this.current(value)) return;
    if (clipboard?.ticket !== ticket || clipboard.cut !== cut || items.length !== count || clipboard.count !== count)
      throw Error("Clipboard changed");
    return items;
  }
  changed() {
    this.send("refresh");
  }
  close() {
    this.closed = true;
    clearTimeout(this.expiry);
    this.channel?.close();
    this.latest = undefined;
    this.value = undefined;
  }
}

export function useFilesClipboard(context: string | undefined, client: AdmetosClient, refresh: () => void) {
  const [clip, change] = useState<ClipboardItems>();
  const [availableUntil, advertise] = useState<number>();
  const board = useRef<TabClipboard | null>(null);
  const current = useRef(refresh);
  useLayoutEffect(() => { current.current = refresh; });
  const [activeBoard, setActiveBoard] = useState({ context, client });
  if (activeBoard.context !== context || activeBoard.client !== client) {
    setActiveBoard({ context, client });
    change(undefined);
    advertise(undefined);
  }
  useLayoutEffect(() => {
    let channel: BroadcastChannel | undefined;
    try {
      if (context) channel = new BroadcastChannel("admetos-files-clipboard-v1-" + context);
    } catch {
      // Browser policies may disallow communication between tabs.
    }
    const active = new TabClipboard(channel, client, change, () => current.current(), advertise);
    board.current = active;
    return () => {
      active.close();
      board.current = null;
    };
  }, [context, client]);
  return {
    clip,
    availableUntil,
    setClip: (value: Local | undefined, expected?: ClipboardItems) => board.current?.put(value, expected),
    readClip: (value: ClipboardItems) => board.current?.read(value),
    currentClip: (value: ClipboardItems) => board.current?.current(value),
    changedClip: () => board.current?.changed(),
  };
}
