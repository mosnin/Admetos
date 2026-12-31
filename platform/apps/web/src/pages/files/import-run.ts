import type { ImportItem, ImportVerdict } from "@admetos/contracts";
import { ClientError, type AdmetosClient, type FilesActor } from "../../client/port";
import { uploadFile } from "../../lib/upload";
import { MiB } from "./formats";
import {
  exclusion,
  leaf,
  parentOf,
  proposedFolders,
  rootNameValid,
  type ImportPlan,
  type ImportRow,
  type Preferences,
  type Feedback,
} from "./import-plan";
import { fingerprint, importType } from "./import-reader";
import { checkedMember, ChangedMember } from "./import-stream";

type Folder = { receipt: ImportItem; state: ImportVerdict; path: string };
export type ImportRun = {
  name: string;
  personal: boolean;
  prefs: Preferences;
  folders: Map<string, Folder>;
  handles: Map<ImportRow, string>;
  finished: boolean;
};
export function startRun(name: string, personal: boolean, prefs: Preferences): ImportRun {
  if (!rootNameValid(name)) throw new Error("Choose a valid folder name.");
  return { name, personal, prefs: { ...prefs }, folders: new Map(), handles: new Map(), finished: false };
}
export function summary(plan: ImportPlan, prefs: Preferences) {
  const selected = plan.rows.filter((row) => !exclusion(row, prefs));
  const files = selected.filter((r) => r.kind === "file");
  const bytes = files.reduce((sum, r) => sum + r.source.bytes, 0);
  return { selected, files, bytes, folders: proposedFolders(selected), shortcuts: selected.filter((r) => r.kind === "shortcut") };
}

export async function verifyReceipts(
  client: AdmetosClient,
  actor: FilesActor,
  items: ImportItem[],
  signal: AbortSignal,
  feedback: Feedback,
) {
  const results: ImportVerdict[] = [];
  for (let i = 0; i < items.length; i += 8) {
    signal.throwIfAborted();
    feedback("Checking saved copies", i, items.length);
    const entries = items.slice(i, i + 8);
    const states = await client.files({ op: "verifyImport", actor, items: entries });
    if (states.length !== entries.length) throw new Error("Incomplete verification. Check again.");
    results.push(...states);
  }
  return results;
}
const verifiedFolder = async (client: AdmetosClient, actor: FilesActor, folder: Folder) => {
  const [verdict] = await client.files({ op: "verifyImport", actor, items: [folder.receipt] });
  folder.state = verdict ?? "unavailable";
  if (verdict !== "verified")
    throw new Error("The import folder changed, moved, became shared or is no longer available. Review it before continuing.");
};

export async function reconcile(client: AdmetosClient, plan: ImportPlan, run: ImportRun, signal: AbortSignal, feedback: Feedback) {
  const folders = [...run.folders.values()];
  const saved = plan.rows.filter((r) => r.saved && r.kind === "file");
  const verdicts = await verifyReceipts(
    client,
    plan.actor,
    [...folders.map((f) => f.receipt), ...saved.map((r) => r.saved!)],
    signal,
    feedback,
  );
  folders.forEach((folder, i) => (folder.state = verdicts[i]!));
  saved.forEach((row, i) => (row.state = verdicts[i + folders.length]!));
  for (const row of plan.rows) {
    if (row.kind !== "folder" || exclusion(row, run.prefs)) continue;
    const folder = run.folders.get(row.path);
    if (folder) {
      row.saved = folder.receipt;
      row.state = folder.state;
    }
  }
}
function uploadIssue(e: unknown) {
  if (e instanceof ChangedMember) return "The source changed after review";
  if (e instanceof ClientError) {
    switch (e.code) {
      case "blocked":
        return "Blocked by the scanner";
      case "full":
      case "unpaid":
        return "Check storage or billing";
      case "too_large":
        return "Above the current upload limit";
      case "offline":
      case "unavailable":
        return "Transfer interrupted. Retry to resume.";
      case "not_found":
      case "forbidden":
        return "Check the destination and your access";
    }
  }
  return "Check the original file and retry";
}
export async function discardPending(client: AdmetosClient, run: ImportRun) {
  const pending = [...run.handles.entries()];
  for (const [row, handle] of pending) {
    try {
      await client.driveAbortUpload(handle);
      run.handles.delete(row);
    } catch {
      /* The reservation expires automatically. */
    }
  }
}

export async function transferExport(client: AdmetosClient, plan: ImportPlan, run: ImportRun, signal: AbortSignal, feedback: Feedback) {
  const { actor } = plan;
  const { files, folders, shortcuts } = summary(plan, run.prefs);
  const paths = ["", ...folders];
  run.finished = false;
  if (run.folders.size) {
    await reconcile(client, plan, run, signal, feedback);
    if ([...run.folders.values()].some((f) => f.state !== "verified"))
      throw new Error("The destination changed. Check the report before continuing.");
  }
  // Never merge names into pre-existing folders. Only identifiers returned
  // by this run can be parents, including after a pause or a retry.
  for (const [i, path] of paths.entries()) {
    signal.throwIfAborted();
    if (run.folders.has(path)) continue;
    const name = path ? leaf(path) : run.name;
    const above = path ? run.folders.get(parentOf(path)) : undefined;
    if (path && !above) throw new Error("Missing destination folder");
    if (above) await verifiedFolder(client, actor, above);
    signal.throwIfAborted();
    const parent = above?.receipt.id ?? null;
    feedback(run.personal ? "Creating folders in My files" : "Creating private folders", i + 1, paths.length);
    const folder = await client.driveNewFolder({
      name,
      parent,
      actor,
      ...(!parent ? { space: run.personal ? "workspace" : "private" } : {}),
    });
    run.folders.set(path, { receipt: { id: folder.id, parent, name }, path, state: "pending" });
  }
  for (const [i, row] of files.entries()) {
    signal.throwIfAborted();
    if (row.saved) continue;
    const destination = run.folders.get(parentOf(row.path))!;
    await verifiedFolder(client, actor, destination);
    signal.throwIfAborted();
    feedback("Copying files", i + 1, files.length);
    const name = leaf(row.path),
      parent = destination.receipt.id;
    try {
      let file: File | ReturnType<typeof checkedMember>;
      if (row.source.stream) {
        if (!row.partDigests) throw new ChangedMember();
        file = checkedMember(name, importType(name), row.source.bytes, row.source.stream, row.partDigests, signal);
      } else {
        const raw = await row.source.open!(signal);
        if (raw.size !== row.source.bytes || (await fingerprint(raw, signal)) !== row.digest) throw new ChangedMember();
        file = new File([raw], name, { type: raw.type || importType(name), lastModified: raw.lastModified });
      }
      signal.throwIfAborted();
      const result = await uploadFile(
        client,
        file,
        { actor, folder: parent },
        {
          signal,
          handle: run.handles.get(row),
          onHandle: (handle) => run.handles.set(row, handle),
          onProgress: (sent) => feedback("Copying file " + (i + 1) + " of " + files.length, sent, Math.max(1, file.size)),
        },
      );
      run.handles.delete(row);
      if (!result.versionId) throw new Error("No receipt");
      row.saved = { name, id: result.id, parent, version: result.versionId, sha256: row.storageDigest!, bytes: file.size };
      row.state = "pending";
      row.reason = undefined;
    } catch (e) {
      signal.throwIfAborted();
      row.reason = uploadIssue(e);
      row.state = "failed";
      if (e instanceof ClientError && ["offline", "unavailable", "forbidden", "unauthenticated", "full", "unpaid"].includes(e.code))
        throw new Error(row.reason);
      const handle = run.handles.get(row);
      if (handle) await client.driveAbortUpload(handle).catch(() => {});
      run.handles.delete(row);
    }
  }
  await reconcile(client, plan, run, signal, feedback);
  for (const [i, row] of shortcuts.entries()) {
    signal.throwIfAborted();
    feedback("Checking shortcuts", i + 1, shortcuts.length);
    const target = row.target;
    const folder = run.folders.get(parentOf(row.path));
    if (!target?.saved || target.state !== "verified" || !folder || folder.state !== "verified") {
      row.state = "failed";
      row.reason = "Verify the target and its folder first";
      continue;
    }
    try {
      await client.files({ op: "importShortcut", actor, location: folder.receipt.id, target: target.saved.id });
      row.state = "linked";
      row.reason = undefined;
    } catch {
      row.state = "failed";
      row.reason = "Shortcut unavailable. Review the target and destination.";
    }
  }
  run.finished = true;
}

export function exportReport(plan: ImportPlan, name: string, prefs: Preferences, run?: ImportRun) {
  const folderReceipts = [...(run?.folders.values() ?? [])].map(({ receipt, state, path }) => ({ path, state, receipt }));
  const rows = plan.rows.map((row) => {
    const reason = exclusion(row, prefs);
    return {
      source: row.source.path,
      destination: row.path,
      kind: row.kind,
      format: row.format,
      bytes: row.source.bytes,
      sha256: row.digest,
      ownerHint: row.hint,
      duplicate: !!(row.known || row.same),
      target: row.target?.path,
      state: reason ? "skipped" : row.state,
      reason: reason || row.reason,
      receipt: row.kind === "file" ? row.saved : undefined,
    };
  });
  return {
    schema: "admetos.files.import.v1",
    date: new Date().toISOString(),
    mode: !run ? "preview" : run.finished ? "finished" : "interrupted",
    actor: plan.actor,
    name,
    otherProductsSkipped: plan.source.outside,
    folders: folderReceipts,
    rows,
  };
}

// Project only receipt fields from untrusted JSON. The server validates
// them independently and never uses a client-provided name as authority.
function receipt(input: unknown): ImportItem {
  const reject = () => {
    throw new Error("Invalid import receipt");
  };
  if (!input || typeof input !== "object" || Array.isArray(input)) return reject();
  const { name, parent, id, bytes, version, sha256 } = input as Record<string, unknown>;
  if (typeof id !== "string" || typeof name !== "string" || !rootNameValid(name)) return reject();
  const folder = /^fld_[A-Za-z0-9]{16,40}$/;
  if (parent !== null && (typeof parent !== "string" || !folder.test(parent))) return reject();
  if (folder.test(id) && bytes === undefined && version === undefined && sha256 === undefined) return { id, parent, name };
  if (
    !parent ||
    !/^fil_[A-Za-z0-9]{16,40}$/.test(id) ||
    typeof version !== "string" ||
    !/^ver_[A-Za-z0-9]{16,40}$/.test(version) ||
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha256)
  )
    return reject();
  return { id, parent, name, version, bytes, sha256 };
}
export async function recheckReport(client: AdmetosClient, input: File, actor: FilesActor, signal: AbortSignal, feedback: Feedback) {
  if (input.size > 32 * MiB) throw new Error("This report is too large.");
  const data = JSON.parse(await input.text());
  if (
    data?.schema !== "admetos.files.import.v1" ||
    !Array.isArray(data.rows) ||
    !Array.isArray(data.folders) ||
    data.rows.length > 2000 ||
    data.folders.length > 2001
  )
    throw new Error("Choose a Files import report.");
  if (actor.workspace !== data.actor?.workspace || actor.person !== data.actor?.person)
    throw new Error("Switch to the account and workspace that created the report.");
  const items: ImportItem[] = [];
  for (const r of [...data.folders, ...data.rows]) {
    if (!r?.receipt) continue;
    items.push(receipt(r.receipt));
  }
  if (!items.length) throw new Error("This report has no saved copies to verify.");
  const states = await verifyReceipts(client, actor, items, signal, feedback);
  return items.map((item, i) => ({ item, state: states[i]! }));
}
