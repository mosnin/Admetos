import { ClientError, type AdmetosClient, type FilesActor } from "../client/port";
import type { DriveItem } from "../client/types";
import { uploadFile } from "./upload";
import { personalRoot } from "./files-destination";
import { displayBytes } from "./file-format";

const MiB = 1024 ** 2;
// Each encrypted buffer adds a 12-byte nonce and a 16-byte GCM tag.
export const offlineBytes = (size: number) => size + 28;
export const offlineLimits = { total: 96 * MiB, single: 32 * MiB, items: 24, expiry: 8 * 3600000, edit: 4 * MiB, office: 24 * MiB };
type Sealed = { nonce: Uint8Array<ArrayBuffer>; bytes: ArrayBuffer };
type Stored = {
  item: DriveItem;
  original: Sealed;
  draft?: Sealed;
  checked: string;
  preparedToEdit: boolean;
  revision: number;
  expiresAt: number;
  writable: boolean;
  version: number;
};
export interface OfflineItem {
  item: DriveItem;
  size: number;
  hasDraft: boolean;
  revision: number;
  writable: boolean;
  version: number;
  expiresAt: number;
  newer: boolean;
}
export type OfflineState = {
  entries: OfflineItem[];
  bytes: number;
  online: boolean;
  locked: boolean;
  pending: string | undefined;
  notice: string;
};
const expired = (e: unknown) => e instanceof ClientError && ["not_found", "forbidden", "blocked"].includes(e.code);
const valid = (item: DriveItem) => item.app === "drive" && !!item.versionId && item.kind !== "folder" && !item.limited && !item.trashedAt;
const length = (s: Sealed) => s.bytes.byteLength + s.nonce.byteLength;
const storedBytes = (s: Stored) => length(s.original) + (s.draft ? length(s.draft) : 0);
const entry = (s: Stored): OfflineItem => ({
  item: s.item,
  size: storedBytes(s),
  version: s.version,
  expiresAt: s.expiresAt,
  writable: s.writable,
  newer: s.checked !== s.item.versionId,
  hasDraft: !!s.draft,
  revision: s.revision,
});
const empty = (): OfflineState => ({ entries: [], bytes: 0, online: true, locked: false, notice: "", pending: undefined });

/** A key exists only while this authenticated shell stays mounted. This
 * deliberately stores no keys, file bytes or handles on the device. */
export class OfflineFiles {
  private data = new Map<string, Stored>();
  private key?: Promise<CryptoKey>;
  private state = empty();
  private listeners = new Set<() => void>();
  private epoch = 0;
  private revision = 0;
  private cleanup = new Set<() => void>();
  onClear(fn: () => void) {
    this.cleanup.add(fn);
  }
  private cleanupReaders() {
    for (const fn of this.cleanup) fn();
    this.cleanup.clear();
  }
  private validation = 0;
  private controller?: AbortController;
  constructor(
    private client: AdmetosClient,
    readonly actor: FilesActor,
    private clock = () => Date.now(),
  ) {}
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  snapshot = () => this.state;
  private emit(patch: Partial<OfflineState> = {}) {
    const entries = Array.from(this.data.values(), entry);
    this.state = { ...this.state, ...patch, entries, bytes: entries.reduce((n, i) => n + i.size, 0) };
    for (const fn of this.listeners) fn();
  }
  private ensure(epoch: number) {
    if (epoch !== this.epoch) throw new Error("The session changed. Open Files again.");
  }
  private async identity() {
    const v = await this.client.viewer();
    if (v.workspace.id !== this.actor.workspace || v.person.id !== this.actor.person) {
      this.clear();
      throw new ClientError("unauthenticated");
    }
    return v.workspace.personal;
  }
  private async authorize(id: string) {
    const detail = await this.client.driveFile(id);
    if (
      detail.delivery?.denied.some((action) => action === "offline" || action === "download" || action === "copy") ||
      detail.external ||
      !valid(detail.item) ||
      detail.item.id !== id
    )
      throw new ClientError("forbidden");
    const acl = await this.client.files({ op: "access", id });
    if (acl.role === "none" || !acl.sources.length || acl.sources.some((s) => s.via === "archive" || s.via === "invite"))
      throw new ClientError("forbidden");
    const now = this.clock();
    const end = Math.min(
      now + offlineLimits.expiry,
      detail.delivery?.approvedUntil ? Date.parse(detail.delivery.approvedUntil) : Infinity,
      ...acl.sources.flatMap((s) => (s.expiresAt ? [Date.parse(s.expiresAt)] : [])),
    );
    if (!Number.isFinite(end) || end <= now) throw new ClientError("forbidden");
    return { detail, end, writable: !detail.item.readOnly && acl.role === "editor" };
  }
  private async cipher(item: DriveItem, kind: "original" | "draft", nonce: Uint8Array<ArrayBuffer>) {
    this.key ??= crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const key = await this.key;
    const additionalData = new TextEncoder().encode(
      JSON.stringify([this.actor.workspace, this.actor.person, item.id, item.versionId, kind]),
    );
    return { key, params: { name: "AES-GCM", iv: nonce, additionalData } };
  }
  private async seal(item: DriveItem, kind: "original" | "draft", source: ArrayBuffer) {
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const { key, params } = await this.cipher(item, kind, nonce);
    const bytes = await crypto.subtle.encrypt(params, key, source);
    return { bytes, nonce };
  }
  private current(id: string) {
    this.expire();
    const stored = this.data.get(id);
    if (!stored || this.state.locked) throw new Error("Check offline access again.");
    return stored;
  }
  async open(id: string, original = false) {
    const s = this.current(id),
      epoch = this.epoch;
    const revision = s.revision;
    const draft = !!s.draft && !original;
    const { nonce, bytes } = draft ? s.draft! : s.original;
    const { key, params } = await this.cipher(s.item, draft ? "draft" : "original", nonce);
    const result = await crypto.subtle.decrypt(params, key, bytes);
    try {
      this.ensure(epoch);
      if (this.current(id) !== s || (!original && s.revision !== revision)) throw new Error("Reopen this file to see the latest copy.");
      return result;
    } catch (error) {
      new Uint8Array(result).fill(0);
      throw error;
    }
  }
  expire = () => {
    const now = this.clock();
    const stale = [...this.data.values()].filter((s) => s.expiresAt <= now);
    if (!stale.length) return;
    for (const s of stale) this.drop(s.item.id);
    this.emit({ notice: "Expired offline copies were removed." });
  };
  private drop(id: string) {
    const s = this.data.get(id);
    if (!s) return;
    if (this.state.pending === id) this.controller?.abort();
    new Uint8Array(s.original.bytes).fill(0);
    if (s.draft) new Uint8Array(s.draft.bytes).fill(0);
    this.data.delete(id);
    // Another file may already have prepared its readers and encrypted
    // its bytes. Its transfer owns cleanup until it commits or fails.
    if (!this.data.size && (!this.state.pending || this.state.pending === id)) {
      this.key = undefined;
      this.cleanupReaders();
    }
  }
  remove(id: string) {
    this.drop(id);
    this.emit({ notice: "Offline copy removed. The online file is unchanged." });
  }
  clear = () => {
    this.epoch++;
    this.validation++;
    this.controller?.abort();
    this.controller = undefined;
    for (const id of this.data.keys()) this.drop(id);
    this.key = undefined;
    this.cleanupReaders();
    this.emit({ locked: false, pending: undefined, notice: "" });
  };
  private begin(id: string) {
    if (this.state.pending || this.state.locked) throw new Error("Another check is in progress. Try again.");
    if (!this.state.online) throw new Error("Reconnect to Files first.");
    this.controller = new AbortController();
    this.emit({ pending: id, notice: "" });
    return { epoch: this.epoch, signal: this.controller.signal };
  }
  private end(epoch: number) {
    if (this.epoch === epoch) {
      this.controller = undefined;
      this.emit({ pending: undefined });
    }
  }
  async latest(id: string) {
    this.current(id);
    await this.identity();
    return (await this.authorize(id)).detail.item;
  }
  async keep(item: DriveItem, prepare: (writable: boolean, signal: AbortSignal) => Promise<void>, cancel?: AbortSignal) {
    cancel?.throwIfAborted();
    this.expire();
    const id = item.id,
      previous = this.data.get(id);
    if (!valid(item) || item.sizeBytes === null || item.sizeBytes > offlineLimits.single)
      throw new Error("Choose an unrestricted Files item up to " + displayBytes(offlineLimits.single) + ".");
    if (previous?.draft) throw new Error("Save or discard your offline edits first.");
    if (
      (!previous && this.data.size >= offlineLimits.items) ||
      this.state.bytes - (previous ? storedBytes(previous) : 0) + offlineBytes(item.sizeBytes) > offlineLimits.total
    )
      throw new Error("Remove an offline copy to free up space.");
    const { epoch, signal } = this.begin(id);
    const controller = this.controller!;
    const abort = () => controller.abort();
    cancel?.addEventListener("abort", abort, { once: true });
    const ensureCurrent = () => {
      this.ensure(epoch);
      cancel?.throwIfAborted();
      signal.throwIfAborted();
      if (!this.state.online || this.state.locked) throw new Error("Reconnect and confirm access before saving offline.");
    };
    const matches = (current: DriveItem) =>
      current.versionId === item.versionId &&
      current.sizeBytes === item.sizeBytes &&
      current.name === item.name &&
      (item.folder === undefined || item.folder === current.folder) &&
      (!item.space || item.space === current.space);
    let staged: Sealed | undefined;
    try {
      await this.identity();
      ensureCurrent();
      const { detail, end, writable } = await this.authorize(id);
      ensureCurrent();
      if (!matches(detail.item)) throw new Error("This file changed. Open the current version first.");
      await prepare(writable, signal);
      ensureCurrent();
      const bytes = await this.client.driveRead(id, { version: item.versionId, offline: true, limit: offlineLimits.single, signal });
      try {
        ensureCurrent();
        if (bytes.byteLength !== item.sizeBytes) throw new Error("The transfer was incomplete. Try again.");
        staged = await this.seal(item, "original", bytes);
      } finally {
        new Uint8Array(bytes).fill(0);
      }
      ensureCurrent();
      await this.identity();
      ensureCurrent();
      const checked = await this.authorize(id);
      ensureCurrent();
      if (!matches(checked.detail.item) || Math.min(end, checked.end) <= this.clock())
        throw new Error("This file changed during preparation. Try again.");
      if (this.data.get(id) !== previous || previous?.draft) throw new Error("The offline selection changed.");
      const stored: Stored = {
        item: { ...detail.item, sample: undefined, snippet: undefined },
        expiresAt: Math.min(end, checked.end),
        checked: item.versionId!,
        preparedToEdit: writable,
        revision: ++this.revision,
        writable: writable && checked.writable,
        version: detail.version,
        original: staged,
      };
      if (previous) new Uint8Array(previous.original.bytes).fill(0);
      this.data.set(id, stored);
      staged = undefined;
      this.emit({ notice: "Available offline in this tab." });
    } catch (e) {
      if (epoch !== this.epoch) throw e;
      if (expired(e)) this.remove(id);
      if (!this.data.size) {
        this.key = undefined;
        this.cleanupReaders();
      }
      if (e instanceof ClientError && e.code === "unauthenticated") this.clear();
      throw e;
    } finally {
      cancel?.removeEventListener("abort", abort);
      if (staged) new Uint8Array(staged.bytes).fill(0);
      this.end(epoch);
    }
  }
  async draft(id: string, value: string | ArrayBuffer, expected?: number) {
    const s = this.current(id),
      epoch = this.epoch;
    if (!s.writable || this.state.pending) throw new Error("You need edit access to queue these changes.");
    const revision = expected ?? s.revision;
    if (revision !== s.revision) throw new Error("The offline draft changed. Reopen it before editing.");
    const max =
      typeof value === "string"
        ? offlineLimits.edit
        : /\.pdf$/i.test(s.item.name)
          ? offlineLimits.single
          : /\.(?:docx|xlsx|pptx)$/i.test(s.item.name)
            ? offlineLimits.office
            : 0;
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
    if (
      bytes.length > max ||
      (typeof value !== "string" && !bytes.length) ||
      bytes.length + 28 + this.state.bytes - (s.draft ? length(s.draft) : 0) > offlineLimits.total
    )
      throw new Error("This draft would exceed the offline limit. Reduce its size or remove another offline file.");
    // Capture a stable snapshot before yielding to the encryption operation.
    const data = typeof value === "string" ? bytes : bytes.slice();
    try {
      const draft = await this.seal(s.item, "draft", data.buffer);
      this.ensure(epoch);
      if (this.current(id) !== s || !s.writable || this.state.pending) throw new Error("Access changed. Check the file again.");
      if (revision !== s.revision) throw new Error("The offline draft changed. Reopen it before editing.");
      if (length(draft) + this.state.bytes - (s.draft ? length(s.draft) : 0) > offlineLimits.total)
        throw new Error("This draft would exceed the offline limit.");
      if (s.draft) new Uint8Array(s.draft.bytes).fill(0);
      s.draft = draft;
      s.revision = ++this.revision;
    } finally {
      data.fill(0);
    }
    this.emit({ notice: "Changes kept in this tab. Review before sending them to Files." });
  }
  discard(id: string, expected?: number) {
    const s = this.current(id);
    if (this.state.pending || (expected !== undefined && expected !== s.revision))
      throw new Error("Check the current draft before discarding.");
    s.revision = ++this.revision;
    if (s.draft) new Uint8Array(s.draft.bytes).fill(0);
    delete s.draft;
    this.emit({ notice: "Draft discarded. The saved version is unchanged." });
  }
  offline = () => {
    this.emit({ online: false });
  };
  async verify() {
    this.expire();
    if (!this.data.size) {
      this.emit({ online: true, locked: false });
      return;
    }
    const check = ++this.validation,
      epoch = this.epoch;
    this.emit({ online: true, locked: true });
    let removed = false;
    try {
      await this.identity();
      for (const [id, s] of this.data) {
        if (check !== this.validation) return;
        try {
          const { detail, end, writable } = await this.authorize(id);
          if (this.data.get(id) !== s || check !== this.validation) continue;
          if (detail.item.versionId !== s.item.versionId && !detail.versions.some((v) => v.id === s.item.versionId))
            throw new ClientError("forbidden");
          s.expiresAt = Math.min(s.expiresAt, end);
          s.checked = detail.item.versionId!;
          s.writable = writable && s.preparedToEdit;
        } catch (e) {
          if (!expired(e)) throw e;
          if (this.data.get(id) === s && check === this.validation) {
            this.drop(id);
            removed = true;
          }
        }
      }
      this.ensure(epoch);
      if (check === this.validation)
        this.emit({ locked: false, notice: removed ? "Some offline copies were removed because access changed." : "" });
    } catch (e) {
      if (check !== this.validation) return;
      if (e instanceof ClientError && e.code === "unauthenticated") this.clear();
      else this.emit({ locked: true, notice: "Couldn’t check your access. Reconnect and try again." });
    }
  }
  async publish(id: string, copy: boolean, budget: number, expected?: number) {
    const s = this.current(id);
    if (!s.draft) throw new Error("No changes to save.");
    if (expected !== undefined && expected !== s.revision) throw new Error("The offline draft changed. Check this version before saving.");
    const { epoch, signal } = this.begin(id);
    try {
      const personal = await this.identity();
      const { detail, writable } = await this.authorize(id);
      this.ensure(epoch);
      if (detail.item.versionId !== s.item.versionId && !detail.versions.some((v) => v.id === s.item.versionId))
        throw new ClientError("forbidden");
      if (!writable && !copy) throw new ClientError("conflict");
      if (!copy && detail.item.versionId !== s.item.versionId) throw new ClientError("conflict");
      const usage = await this.client.driveUsage();
      this.ensure(epoch);
      if (this.current(id) !== s) throw new Error("The selection changed.");
      const data = await this.open(id);
      let file: File;
      try {
        const amount = usage.bytes + (usage.reservedBytes ?? 0) + data.byteLength;
        if (
          !Number.isSafeInteger(budget) ||
          budget < amount ||
          amount > usage.quota ||
          (usage.writesHeld && amount > (usage.freeBytes ?? 0))
        )
          throw new Error("Storage changed. Review the total again.");
        if (this.current(id) !== s) throw new Error("The selection changed.");
        file = new File([data], copy ? "Offline copy - " + s.item.name.slice(-220) : detail.item.name, {
          type: s.item.mediaType || detail.mediaType || "application/octet-stream",
        });
      } finally {
        new Uint8Array(data).fill(0);
      }
      const saved = await uploadFile(
        this.client,
        file,
        copy
          ? { folder: null, space: personalRoot(personal), actor: this.actor }
          : { folder: detail.item.folder ?? null, actor: this.actor, replace: id, baseVersionId: s.item.versionId },
        { signal },
      );
      this.ensure(epoch);
      this.drop(id);
      this.emit({
        notice: copy
          ? personal
            ? "Saved in My files. The original is unchanged."
            : "Private copy saved. The original is unchanged."
          : "Version saved. Choose the new version to work offline again.",
      });
      return saved;
    } catch (e) {
      if (e instanceof ClientError && e.code === "unauthenticated") this.clear();
      else if (e instanceof ClientError && (e.code === "not_found" || e.code === "forbidden" || e.code === "conflict")) await this.verify();
      throw e;
    } finally {
      this.end(epoch);
    }
  }
}
