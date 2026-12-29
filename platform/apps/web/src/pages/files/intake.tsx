import { useEffect, useRef, useState } from "react";
import { DropReview } from "./drop-review";
import { ExistingAudience } from "./save-audience";
import type { DropReplies, FileCollision, BudgetReplies } from "@admetos/contracts";
import type { AdmetosClient } from "../../client/port";
import type { DriveUsageView } from "../../client/types";
import type { useUploads } from "../../components/file-transfers";
import { Button, Modal, inputCls } from "../../components/ui";
import { incrementalCost, dollars } from "./pricing";
import { useClient } from "../../lib/data";
import { checkSources, type SourceEntry } from "../../lib/file-drop";
import type { UploadTarget } from "../../lib/upload";
import { useShell } from "../../shell";
import { displayBytes, MiB } from "./formats";
import { previewAdvisory } from "./support";

type Group = { sources: SourceEntry[]; target: UploadTarget };
type Intent = Group & {
  reviewedTree?: boolean;
  reviewDestination?: "drop" | "picker";
  resolve: (groups: Group[]) => void;
  reject: (e: Error) => void;
};
type Choice = "keep" | "replace" | "skip";
type Conflict = { key: string; name: string; existing?: FileCollision; directory: boolean };
type Check = { allowance?: BudgetReplies["allowance"]; conflicts: Conflict[]; usage: DriveUsageView };
export type Review = (file: File, target: UploadTarget) => Promise<{ file: File; target: UploadTarget } | undefined>;

const top = (s: SourceEntry) => s.path[0] ?? s.file!.name;
const key = (name: string) => name.trim().toLowerCase();
const GiB = 1024 ** 3;
function previews(sources: SourceEntry[], usage: DriveUsageView) {
  return sources.flatMap(({ file }) => {
    if (!file || (file.size < 8 * MiB && file.size <= (usage.maxFileBytes ?? Infinity))) return [];
    const hint = previewAdvisory(file, usage);
    return hint ? [{ name: file.name, hint }] : [];
  });
}
const bytes = (sources: SourceEntry[]) => sources.reduce((sum, s) => sum + (s.file?.size ?? 0), 0);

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

/** A queue of independent intents. A second drop cannot replace the files or
 * destination being confirmed in an earlier dialog. */
export function useIntake(uploads: ReturnType<typeof useUploads>, onError: (m: string) => void, storage?: DriveUsageView) {
  const client = useClient();
  const { viewer } = useShell();
  const [requests, set] = useState<Intent[]>([]);
  const head = requests[0];
  const [check, setCheck] = useState<Check>();
  const [area, setArea] = useState<DropReplies["reviewDrop"] | null>();
  const chooseArea = (request: Intent, target: UploadTarget, sources = request.sources) => {
    setArea(undefined);
    set((q) => q.map((entry) => (entry === request ? { ...entry, target, sources, reviewedTree: true } : entry)));
  };
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const seq = useRef(0);
  const finish = (request: Intent, groups: Group[], error?: Error) => {
    set((q) => q.filter((v) => v !== request));
    setCheck(undefined);
    setArea(undefined);
    setChoices({});
    if (error) request.reject(error);
    else request.resolve(groups);
  };
  useEffect(() => {
    if (!head) return;
    const n = ++seq.current;
    if (head.reviewDestination && !head.target.drop) {
      const { folder, space = "workspace" } = head.target;
      // Ask about the destination first. No local name, path or content
      // travels in this request, even for the collision check.
      void client.files({ op: "reviewDrop", folder, space }).then(
        (result) => {
          if (seq.current !== n) return;
          // A picker opened from an explicitly labelled location can proceed
          // unless there are additional grants or an inherited audience.
          const labelled = head.reviewDestination === "picker" && result.audience !== "shared" && !result.access.length;
          const tree = head.sources.some((s) => s.path.length > 0 && (!head.reviewedTree || s.path.length > result.levels));
          if (!tree && (labelled || (!folder && (result.audience === "self" || result.audience === "account")))) {
            chooseArea(head, { ...head.target, drop: result.approval });
          } else setArea(result);
        },
        () => {
          if (seq.current !== n) return;
          if (!folder && (space === "private" || viewer?.workspace.personal)) {
            finish(head, [], new Error("Couldn’t check the private destination. Try again."));
          } else setArea(null);
        },
      );
      return () => {
        seq.current++;
      };
    }
    void inspect(client, head).then(
      (result) => {
        if (seq.current !== n) return;
        const projected = estimate(result.usage, bytes(head.sources));
        const budget = result.allowance;
        const warn = budget && (budget.ceiling - budget.available + bytes(head.sources)) * 100 >= budget.ceiling * budget.warning;
        if (warn || result.conflicts.length || projected.over || projected.exceeds || previews(head.sources, result.usage).length)
          setCheck(result);
        else finish(head, [head]);
      },
      (e) => {
        if (seq.current === n)
          finish(
            head,
            [],
            new Error(
              e instanceof Error && e.name === "Error" ? e.message : "Couldn’t verify the upload destination or storage. Try again.",
            ),
          );
      },
    );
    return () => {
      seq.current++;
    };
  }, [head, client]);
  const enqueue = (group: Omit<Intent, "resolve" | "reject">) =>
    new Promise<Group[]>((resolve, reject) => set((q) => [...q, { ...group, resolve, reject }]));
  const add = (sources: SourceEntry[], target: UploadTarget, reviewDestination: "picker" | "drop" = "picker", reviewedTree = false) => {
    if (!sources.length) return;
    try {
      checkSources(sources, true);
    } catch (err) {
      onError((err as Error).message);
      return;
    }
    void enqueue({ sources, target, reviewDestination, reviewedTree }).then(
      (groups) => {
        for (const batch of groups) uploads.add(batch.sources, batch.target);
      },
      (e) => onError(e.message),
    );
  };
  const review: Review = async (file, target) => {
    const actor = viewer ? { workspace: viewer.workspace.id, person: viewer.person.id } : undefined;
    const [chosen] = await enqueue({ sources: [{ file, path: [] }], target: { ...target, actor } });
    if (chosen?.sources[0]?.file) return { file: chosen.sources[0].file, target: chosen.target };
  };
  let dialog = null;
  if (head && area !== undefined) {
    dialog = (
      <DropReview
        target={head.target}
        sources={head.sources}
        result={area}
        onClose={() => finish(head, [])}
        storage={storage}
        onChoose={(target, sources) => chooseArea(head, target, sources)}
      />
    );
  }
  if (head && check) {
    const { usage, conflicts } = check;
    const skipped = new Set(conflicts.filter((c) => choices[c.key] === "skip").map((c) => c.key));
    const incoming = head.sources.filter((s, i) => !skipped.has(s.path.length ? "dir:" + key(top(s)) : "file:" + i));
    const estimateNow = estimate(usage, bytes(incoming));
    const warnings = previews(incoming, usage);
    const oversize = incoming.some((s) => (s.file?.size ?? 0) > (usage.maxFileBytes ?? Infinity));
    const allowance = check.allowance;
    const overBudget = !!allowance && bytes(incoming) > allowance.available;
    const blocked = overBudget || oversize || estimateNow.exceeds || (!!usage.writesHeld && estimateNow.over > 0);
    const pricing = incrementalCost(usage, bytes(incoming));
    const title = conflicts.length
      ? "Review matching names"
      : oversize
        ? "Check file size"
        : blocked
          ? "Check storage"
          : estimateNow.over
            ? "Review storage cost"
            : "Before you upload";
    dialog = (
      <Modal
        open
        title={title}
        onClose={() => finish(head, [])}
        footer={
          <>
            <Button onClick={() => finish(head, [])}>Cancel</Button>
            <Button
              variant="primary"
              disabled={blocked && !!incoming.length}
              onClick={() => finish(head, resolveIntake(head, check, choices))}
            >
              {!incoming.length ? "Skip all" : incoming.length === 1 ? "Continue" : "Continue with " + incoming.length}
            </Button>
          </>
        }
      >
        <div className="files-intake">
          <strong>
            {viewer?.workspace.name} · {displayBytes(bytes(incoming))} selected
          </strong>
          {!!warnings.length && (
            <div className="files-before-upload">
              {warnings.slice(0, 5).map(({ name, hint }, i) => (
                <div key={i}>
                  <strong>{name}</strong>
                  <br />
                  <small>{hint}</small>
                </div>
              ))}
              {warnings.length > 5 && <p>{warnings.length - 5} more files with limited previews or size restrictions.</p>}
            </div>
          )}
          {conflicts.length > 1 && (
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setChoices({})}>
                Keep all
              </Button>
              <Button size="sm" onClick={() => setChoices(Object.fromEntries(conflicts.map((c) => [c.key, "skip"])))}>
                Skip matches
              </Button>
            </div>
          )}
          {conflicts.map((c) => (
            <label key={c.key}>
              <span>
                {c.name}
                <small>
                  {c.existing
                    ? c.existing.matches > 1
                      ? c.existing.matches + " existing items"
                      : (c.existing.bytes != null ? displayBytes(c.existing.bytes) + " · " : "") +
                        new Date(c.existing.updatedAt).toLocaleString()
                    : "Also in this upload"}
                </small>
                {!c.directory && c.existing?.audience && <ExistingAudience access={c.existing.audience} />}
                {!c.directory && head.target.drop && c.existing?.versionId && c.existing.matches === 1 && !c.existing.audience && (
                  <small>Couldn’t verify sharing for replacement. Keep a separate copy or skip this file.</small>
                )}
              </span>
              <select
                className={inputCls}
                aria-label={"Action for " + c.name}
                value={choices[c.key] ?? "keep"}
                onChange={(e) => setChoices({ ...choices, [c.key]: e.target.value as Choice })}
              >
                <option value="keep">Keep both</option>
                {!c.directory && c.existing?.versionId && c.existing.matches === 1 && (!head.target.drop || c.existing.audience) && (
                  <option value="replace">Replace as new version</option>
                )}
                <option value="skip">Skip</option>
              </select>
            </label>
          ))}
          {conflicts.length > 0 && (
            <p>Keeping both adds a number to the new name. Replacing preserves access, links and earlier versions.</p>
          )}
          <p>
            Up to {displayBytes(estimateNow.projected)} of {displayBytes(usage.quota)} after upload. {displayBytes(usage.freeBytes ?? 0)}{" "}
            included.
          </p>
          {estimateNow.over > 0 && (
            <p>
              Additional storage costs {dollars(usage.microsPerGiBMonth ?? 0)} per GiB over 30 days. Today’s peak is{" "}
              {displayBytes(pricing.peak)}. Including reservations, up to {dollars(pricing.today)} today
              {pricing.increase > 0 ? " (+" + dollars(pricing.increase) + " from this upload)" : ""} and {dollars(pricing.monthly)} over 30
              days at this usage. Duplicate bytes may reduce the total.
            </p>
          )}
          {allowance && (
            <p>
              Library budget · {displayBytes(allowance.available)} of {displayBytes(allowance.ceiling)} available before upload.{" "}
              {overBudget ? "" : displayBytes(allowance.available - bytes(incoming)) + " would remain."}
            </p>
          )}
          {blocked && (
            <p role="alert">
              {oversize
                ? "Remove the oversized files or choose smaller copies."
                : overBudget
                  ? "This would exceed the library budget. Choose a smaller upload, another library or ask a manager for more space."
                  : usage.writesHeld && estimateNow.over > 0
                    ? "Uploads are paused. Check billing."
                    : "This would exceed the storage limit. Free space or ask a manager to raise the limit."}
            </p>
          )}
        </div>
      </Modal>
    );
  }
  return {
    uploads: { ...uploads, add, drop: (sources: SourceEntry[], target: UploadTarget) => add(sources, target, "drop") },
    review,
    dialog,
    checking: !!head && !check && area === undefined,
  };
}
