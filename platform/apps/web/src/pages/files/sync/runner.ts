import type { FolderIncident, SyncGuard, SyncReference } from "@admetos/contracts";
import { ClientError, type AdmetosClient } from "../../../client/port";
import type { DrivePlace, DriveUsageView, DriveItem } from "../../../client/types";
import { uploadFile } from "../../../lib/upload";
import { displayBytes } from "../formats";
import { isExcluded, scanDisk, localFile, recovery, writeDisk, folder } from "./disk";
import { canonical, leaf, folders, pathKey, pathError, plan, limit, type Last, type Cloud, type Mode, type Movement, type Row } from "./plan";
import { incrementalCost } from "../pricing";

export type Run = {
  guard: SyncGuard;
  client: AdmetosClient;
  disk: FileSystemDirectoryHandle;
  space: DrivePlace["space"];
  mode: Mode;
  rules: string[];
  signal: AbortSignal;
  tell: (text: string) => void;
};
export class SyncProblem extends Error {}
const changed = () => new SyncProblem("The account, folder or files changed after review. Compare again.");
async function active(run: Run, brief = true) {
  run.signal.throwIfAborted();
  const status = await run.client.files({ op: "syncCheck", ...run.guard, brief });
  run.signal.throwIfAborted();
  return status;
}
const pin = (m: Cloud): SyncReference => ({ path: pathKey(m.path), id: m.id, version: m.version });
async function listing(run: Run, id: string, relative: string) {
  const { client, guard, space, signal } = run;
  let cursor: string | undefined,
    writable = true;
  const items: DriveItem[] = [],
    seen = new Set<string>();
  do {
    signal.throwIfAborted();
    const page = await client.drive({ folder: id, space, cursor });
    if (page.folder?.id !== id || page.folder.space !== space || page.folder.limited || page.folder.sharedSpace || page.folder.app)
      throw changed();
    if (guard.root !== id) {
      const at = page.path.findIndex((f) => f.id === guard.root);
      if (at < 0 || [...page.path.slice(at + 1), page.folder].map((f) => f.name).join("/") !== relative) throw changed();
    }
    if (page.writable === false) writable = false;
    for (const item of page.items) {
      if (seen.has(item.id)) throw changed();
      seen.add(item.id);
      items.push(item);
    }
    if (items.length > limit.entries) throw new SyncProblem("Choose a folder with up to 2,000 items.");
    cursor = page.cursor;
  } while (cursor);
  return { items, writable };
}

async function cloudTree(run: Run) {
  const result: Cloud[] = [],
    dirs = new Map<string, string>([["", run.guard.root]]);
  const visited = new Set<string>();
  let skipped = 0,
    bytes = 0;
  async function inspect(id: string, path: string) {
    if (visited.has(id)) throw changed();
    visited.add(id);
    const { items, writable } = await listing(run, id, path);
    const counts = new Map<string, number>();
    for (const file of items) counts.set(canonical(file.name), (counts.get(canonical(file.name)) ?? 0) + 1);
    const filters: Record<string, boolean> = {};
    const ids = items.filter((i) => i.kind === "folder").map((i) => i.id);
    for (let i = 0; i < ids.length; i += 75) {
      const restrictions = await run.client.files({ op: "deliveryFlags", ids: ids.slice(i, i + 75) });
      for (const [id, flags] of Object.entries(restrictions)) if (flags.denied.includes("offline")) filters[id] = true;
    }
    for (const f of items) {
      run.signal.throwIfAborted();
      if (isExcluded(f.name, run.rules)) {
        skipped++;
        continue;
      }
      if (result.length >= limit.entries) throw new SyncProblem("Choose a smaller folder with up to 2,000 files and subfolders.");
      const name = path ? path + "/" + f.name : f.name;
      const n: Cloud = {
        path: name,
        id: f.id,
        version: f.versionId ?? "",
        parent: id,
        updated: Date.parse(f.updatedAt),
        folder: f.kind === "folder",
        bytes: f.sizeBytes ?? 0,
        hash: "",
        writable: writable && !f.readOnly,
      };
      result.push(n);
      if (counts.get(canonical(f.name))! > 1) n.issue = "Duplicate names in Files";
      else if (f.limited || f.sharedSpace || f.app !== "drive" || f.space !== run.space || filters[f.id]) n.issue = "Restricted folder or file";
      else if (pathError(name)) n.issue = pathError(name);
      else if (n.folder) {
        dirs.set(name, n.id);
        await inspect(f.id, name);
      } else if (!n.version || f.sizeBytes === null || n.bytes > limit.files) n.issue = "Unavailable or over the sync limit";
      else if ((bytes += n.bytes) > limit.bytes) throw new SyncProblem("Sync checks up to 8 GiB. Exclude some items and try again.");
    }
  }
  await inspect(run.guard.root, "");
  return { result, dirs, skipped };
}

export async function compare(run: Run) {
  const { client, guard, signal, tell } = run;
  tell("Checking the folder and export policy…");
  const session = await active(run, false);
  const prior = new Map<string, Last>(session.paths.map((path) => [path, { path }]));
  const cloud = await cloudTree(run);
  const files = cloud.result.filter((m) => !m.folder && !m.issue);
  for (let i = 0; i < files.length; i += 40) {
    signal.throwIfAborted();
    const group = files.slice(i, i + 40);
    const results = await client.files({ op: "syncFiles", ...guard, files: group.map(pin), record: false });
    for (const f of group) {
      const meta = results[f.id];
      if (!meta) {
        f.issue = "Restricted, moved or unavailable";
        continue;
      }
      f.hash = meta.hash;
      if (meta.locked) f.writable = false;
      if (meta.base) {
        const path = pathKey(f.path);
        prior.set(path, { path, id: f.id, ...meta.base });
      }
    }
  }
  const selected = await scanDisk(run.disk, run.rules, signal, tell);
  const report = plan(selected.nodes, cloud.result, [...prior.values()], run.mode, session.writable);
  const [usage, allowance] = await Promise.all([
    client.driveUsage(),
    run.space === "private" ? null : client.files({ op: "allowance", area: run.space, item: guard.root }),
  ]);
  signal.throwIfAborted();
  return {
    ...report,
    skipped: cloud.skipped + selected.skipped,
    dirs: cloud.dirs,
    usage,
    allowance: allowance?.available,
    rootName: session.name,
    scope: session.scope,
  };
}
export type Comparison = Awaited<ReturnType<typeof compare>>;
export function incident(result: Comparison): FolderIncident {
  return result.signals.unusual ? "unusual" : result.reason.includes("missing") ? "missing" : "changes";
}
export const over = (usage: DriveUsageView, n: number, allowance?: number) => {
  const { amount } = incrementalCost(usage, n);
  return n > 0 && (amount > usage.quota || (!!usage.writesHeld && amount > (usage.freeBytes ?? usage.quota)) || n > (allowance ?? Infinity));
};
async function checkRemote(run: Run, src: Cloud) {
  run.signal.throwIfAborted();
  const r = await run.client.files({ op: "syncFiles", ...run.guard, files: [pin(src)], record: false });
  if (r[src.id]?.hash !== src.hash) throw changed();
  run.signal.throwIfAborted();
  return r[src.id]!;
}
async function ensureParent(run: Run, path: string, dirs: Map<string, string>) {
  const { client, signal, guard, space } = run;
  let id = guard.root,
    parent = "";
  for (const part of path.split("/").filter(Boolean)) {
    const next = parent ? parent + "/" + part : part;
    const known = dirs.get(next);
    if (known) id = known;
    else {
      const latest = await listing(run, id, parent);
      if (!latest.writable || latest.items.some((v) => canonical(v.name) === canonical(part))) throw changed();
      await active(run);
      const added = await client.driveNewFolder({ actor: guard.actor, parent: id, name: part, space });
      if (added.name !== part) throw changed();
      id = added.id;
      dirs.set(next, id);
    }
    signal.throwIfAborted();
    parent = next;
  }
  const current = await listing(run, id, parent);
  if (!current.writable) throw changed();
  const restrictions = await client.files({ op: "deliveryFlags", ids: [id] });
  if (restrictions[id]?.denied.includes("offline")) throw changed();
  return { id, items: current.items };
}
async function push(run: Run, row: Row, dirs: Map<string, string>, path: string, replace: boolean, scope: string) {
  const { client, disk, signal, guard, space, tell } = run;
  const file = await localFile(disk, row.local!, signal);
  const parent = await ensureParent(run, folders(path).join("/"), dirs);
  const current = parent.items.filter((v) => canonical(v.name) === canonical(leaf(path)));
  const source = replace ? row.remote : undefined;
  if (source) {
    if (
      current.length !== 1 ||
      current[0]!.id !== source.id ||
      current[0]!.versionId !== source.version ||
      (await checkRemote(run, source)).locked
    )
      throw changed();
  } else if (current.length) throw changed();
  const status = await active(run);
  if (!status.writable || scope !== status.scope) throw changed();
  const target = source ? { replace: source.id, baseVersionId: source.version } : {};
  let handle = "";
  try {
    const item = await uploadFile(
      client,
      file.name === leaf(path) ? file : new File([file], leaf(path), { type: file.type }),
      {
        ...target,
        sync: { ...guard, scope, path: pathKey(path), hash: row.local!.hash },
        space,
        folder: parent.id,
        actor: guard.actor,
      },
      {
        signal,
        onHandle: (h) => (handle = h),
        onProgress: (n) => tell("Uploading " + path + " · " + displayBytes(n) + " of " + displayBytes(file.size)),
      },
    );
    if (!item.versionId) throw changed();
    const saved: Cloud = { ...row.local!, path, id: item.id, parent: parent.id, version: item.versionId, writable: true };
    await checkRemote(run, saved);
    return saved;
  } catch (e) {
    if (handle) await client.driveAbortUpload(handle).catch(() => {});
    throw e;
  }
}
export function copyName(path: string, suffix: string) {
  const name = leaf(path),
    i = name.lastIndexOf(".");
  const stem = i > 0 ? name.slice(0, i) : name,
    ext = i > 0 ? name.slice(i) : "";
  const alt = Array.from(stem).slice(0, 36).join("") + " (device " + suffix + ")" + ext;
  const out = [...folders(path), alt].join("/");
  if (pathError(out)) throw new SyncProblem("Shorten the file name to keep both copies.");
  return out;
}
async function confirmPair(run: Run, list: Cloud[]) {
  if (!list.length) return;
  run.signal.throwIfAborted();
  await run.client.files({ op: "syncFiles", ...run.guard, record: true, files: list.map(pin) });
}
export type Progress = { up: number; down: number; completed: number; backups: number; current: string };
export async function apply(run: Run, comparison: Comparison, choices: Map<string, Movement>, suffix: string, update: (p: Progress) => void) {
  const { guard, client, signal, disk, tell } = run;
  const progress: Progress = { up: 0, down: 0, completed: 0, backups: 0, current: "" };
  const start = await active(run);
  if (start.name !== comparison.rootName || start.scope !== comparison.scope) throw changed();
  const dirs = new Map(comparison.dirs);
  const matching = comparison.rows.filter((r) => r.kind === "same" && r.remote && !r.remote.folder).map((r) => r.remote!);
  for (let i = 0; i < matching.length; i += 40) await confirmPair(run, matching.slice(i, i + 40));
  const selected = comparison.rows.filter((r) => choices.has(r.key)).sort((a, b) => folders(a.path).length - folders(b.path).length);
  for (const row of selected) {
    signal.throwIfAborted();
    progress.current = row.path;
    update({ ...progress });
    tell("Checking " + row.path);
    const move = choices.get(row.key)!;
    if (!row.allowed.includes(move)) throw changed();
    if (row.remote?.folder || row.local?.folder) {
      if (move === "push") await ensureParent(run, row.path, dirs);
      else {
        await active(run);
        await listing(run, row.remote!.id, row.path);
        await folder(disk, row.path.split("/"), signal, true);
      }
    } else if (move === "push") {
      const saved = await push(run, row, dirs, row.path, !!row.remote, comparison.scope);
      progress.up++;
      await confirmPair(run, [saved]);
    } else {
      const source = row.remote!;
      await checkRemote(run, source);
      if (row.local) {
        const backup = move === "both" ? copyName(row.path, suffix) : [recovery, suffix, row.path].join("/");
        const original = await localFile(disk, row.local, signal);
        tell("Keeping " + backup);
        await writeDisk(
          disk,
          backup,
          row.local,
          async () => original.stream(),
          signal,
          async () => {
            await active(run);
          },
          () => {},
        );
        progress.backups++;
        if (move === "both") {
          const saved = await push(run, row, dirs, backup, false, comparison.scope);
          progress.up++;
          await confirmPair(run, [saved]);
        }
      }
      await checkRemote(run, source);
      await writeDisk(
        disk,
        row.path,
        source,
        () => client.driveStream(source.id, source.version, guard.actor, signal),
        signal,
        async () => {
          await checkRemote(run, source);
        },
        (n) => tell("Downloading " + row.path + " · " + displayBytes(n) + " of " + displayBytes(source.bytes)),
        row.local,
      );
      progress.down++;
      await confirmPair(run, [source]);
    }
    progress.completed++;
    update({ ...progress });
  }
  signal.throwIfAborted();
  const completed = await client.files({ op: "syncComplete", ...guard, up: progress.up, down: progress.down });
  return { progress, completed };
}

export function describeFailure(error: unknown) {
  if (error instanceof SyncProblem) return error.message;
  if (error instanceof ClientError) {
    if (error.code === "offline") return "Reconnect to Admetos to compare again.";
    if (["full", "too_large", "unpaid"].includes(error.code)) return "Check available storage, budget and upload limits.";
    if (["forbidden", "not_found", "blocked"].includes(error.code)) return "Check folder access and Devices and transfers in Files settings.";
    if (error.code === "conflict") return "The pair, destination or a file changed. Refresh and compare again.";
  }
  if (error instanceof Error) {
    if (["NotAllowedError", "SecurityError"].includes(error.name)) return "Folder permission is unavailable. Choose a folder you can access.";
    if (error.name === "QuotaExceededError") return "Free up space on this device and compare again.";
    if (error.name === "AbortError") return "Stopped. Completed files remain available.";
    if (
      error.name === "Error" &&
      /^(Choose |A local file |The transfer ended|Enter up to |Unexpected file |The file contents)/.test(error.message)
    )
      return error.message;
  }
  return "A file or its permissions changed. Check this folder and compare again.";
}
