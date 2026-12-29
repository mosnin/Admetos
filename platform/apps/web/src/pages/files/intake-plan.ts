import type { FileCollision, BudgetReplies } from "@admetos/contracts";
import type { AdmetosClient } from "../../client/port";
import type { DriveUsageView } from "../../client/types";
import { checkSources, type SourceEntry } from "../../lib/file-drop";
import type { UploadTarget } from "../../lib/upload";
import { GiB } from "./pricing";

export type Group = { sources: SourceEntry[]; target: UploadTarget };
export type Choice = "keep" | "replace" | "skip";
type Conflict = { key: string; name: string; existing?: FileCollision; directory: boolean };
export type Check = { allowance?: BudgetReplies["allowance"]; conflicts: Conflict[]; usage: DriveUsageView };
export type Review = (file: File, target: UploadTarget) => Promise<{ file: File; target: UploadTarget } | undefined>;

export const top = (s: SourceEntry) => s.path[0] ?? s.file!.name;
export const key = (name: string) => name.trim().toLowerCase();
export const bytes = (sources: SourceEntry[]) => sources.reduce((sum, s) => sum + (s.file?.size ?? 0), 0);

export function estimate(usage: DriveUsageView, additional: number) {
  const reserved = usage.reservedBytes ?? 0;
  const projected = usage.bytes + reserved + additional;
  const over = Math.max(0, projected - (usage.freeBytes ?? usage.quota));
  return { projected, over, exceeds: projected > usage.quota, price: ((over / GiB) * (usage.microsPerGiBMonth ?? 0)) / 1e6 };
}
export async function inspect(client: AdmetosClient, group: Group): Promise<Check> {
  const { target, sources } = group;
  checkSources(sources);
  const names = [...new Set(sources.map(top))];
  const duplicates = new Map<string, FileCollision>();
  if (!target.replace) {
    // Stay within the session Worker's request-body limit, even for 255
    // four-byte code points. Do not load unrelated filenames into the page.
    for (let i = 0; i < names.length; i += 12) {
      const found = await client.files({
        op: "preflight",
        ...(target.drop ? { reviewReplacement: true as const } : {}),
        space: target.space ?? "workspace",
        folder: target.folder,
        names: names.slice(i, i + 12),
      });
      for (const hit of found) duplicates.set(key(hit.name), hit);
    }
  }
  const seen = new Set<string>();
  const conflicts: Conflict[] = [];
  sources.forEach((source, i) => {
    const name = top(source),
      k = key(name),
      directory = !!source.path.length;
    const existing = duplicates.get(k);
    if (directory && seen.has(k)) return;
    if (seen.has(k) || existing)
      conflicts.push({ key: directory ? "dir:" + k : "file:" + i, name, existing: seen.has(k) ? undefined : existing, directory });
    seen.add(k);
  });
  const item = target.replace ?? target.folder;
  const [usage, allowance] = await Promise.all([
    client.driveUsage(),
    target.space === "private"
      ? null
      : client.files({ op: "allowance", area: target.space ?? "workspace", ...(item ? { item } : {}) }).catch(() => null),
  ]);
  return { conflicts, usage, allowance: typeof allowance?.available === "number" ? allowance : null };
}

function renamed(name: string, taken: Set<string>, folder: boolean) {
  const dot = name.lastIndexOf(".");
  const ext = !folder && dot > 0 ? name.slice(dot) : "";
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    const suffix = " (" + i + ")" + ext;
    const candidate = stem.slice(0, Math.max(1, 255 - suffix.length)) + suffix;
    if (!taken.has(key(candidate))) return candidate;
  }
}

export function resolveIntake(group: Group, check: Check, choices: Record<string, Choice>): Group[] {
  if (!check.conflicts.length) return [group];
  const conflicts = new Map(check.conflicts.map((c) => [c.key, c]));
  const renamedDirs = new Map<string, string>();
  const taken = new Set(group.sources.map((s) => key(top(s))));
  const out: Group[] = [];
  const ordinary: SourceEntry[] = [];
  group.sources.forEach((s, i) => {
    const name = top(s),
      k = key(name);
    const conflict = conflicts.get(s.path.length ? "dir:" + k : "file:" + i);
    if (!conflict) {
      ordinary.push(s);
      return;
    }
    const choice = choices[conflict.key] ?? "keep";
    if (choice === "skip") return;
    if (
      choice === "replace" &&
      conflict.existing?.versionId &&
      conflict.existing.matches === 1 &&
      (!group.target.drop || conflict.existing.audience) &&
      s.file &&
      !s.path.length
    ) {
      out.push({
        sources: [s],
        target: {
          ...group.target,
          ...(group.target.drop ? { drop: { ...group.target.drop, replace: conflict.existing.audience!.proof } } : {}),
          replace: conflict.existing.id,
          baseVersionId: conflict.existing.versionId,
        },
      });
      return;
    }
    const fresh = (s.path.length && renamedDirs.get(k)) || renamed(name, taken, !!s.path.length);
    taken.add(key(fresh));
    if (s.path.length) {
      renamedDirs.set(k, fresh);
      ordinary.push({ ...s, path: [fresh, ...s.path.slice(1)] });
    } else if (s.file)
      ordinary.push({ file: new File([s.file], fresh, { type: s.file.type, lastModified: s.file.lastModified }), path: [] });
  });
  if (ordinary.length) out.unshift({ sources: ordinary, target: group.target });
  return out;
}
