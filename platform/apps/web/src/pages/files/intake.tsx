import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { folderManifest } from "../../lib/folder-transfer";
import { ClientError } from "../../client/port";
import { DropReview } from "./drop-review";
import { ExistingAudience } from "./save-audience";
import type { DropReplies } from "@admetos/contracts";
import { type Check, type Choice, type Group, type Review, key, top, bytes, inspect, estimate, resolveIntake } from "./intake-plan";
import type { DriveUsageView } from "../../client/types";
import type { useUploads } from "../../components/file-transfers";
import { Button, Modal, Select } from "../../components/ui";
import { incrementalCost, dollars } from "./pricing";
import { useClient } from "../../lib/data";
import { checkSources, type SourceEntry } from "../../lib/file-drop";
import type { UploadTarget } from "../../lib/upload";
import { useShell } from "../../shell";
import { displayBytes, MiB } from "./formats";
import { previewAdvisory } from "./support";

export { type Review, estimate, inspect, resolveIntake };

type Intent = Group & {
  reviewedTree?: boolean;
  reviewDestination?: "drop" | "picker" | "paste";
  resolve: (groups: Group[]) => void;
  reject: (e: Error) => void;
};
function previews(sources: SourceEntry[], usage: DriveUsageView) {
  return sources.flatMap(({ file }) => {
    if (!file || (file.size < 8 * MiB && file.size <= (usage.maxFileBytes ?? Infinity))) return [];
    const hint = previewAdvisory(file, usage);
    return hint ? [{ name: file.name, hint }] : [];
  });
}
/** A queue of independent intents. A second drop cannot replace the files or
 * destination being confirmed in an earlier dialog. */
export function useIntake(uploads: ReturnType<typeof useUploads>, onError: (m: string) => void, storage?: DriveUsageView) {
  const client = useClient();
  const { viewer } = useShell();
  const [requests, set] = useState<Intent[]>([]);
  const head = requests[0];
  const [check, setCheck] = useState<Check>();
  const [prepare, saving] = useState<Group>();
  const [area, setArea] = useState<DropReplies["reviewDrop"] | null>();
  const chooseArea = (request: Intent, target: UploadTarget, sources = request.sources) => {
    setArea(undefined);
    set((q) => q.map((entry) => (entry === request ? { ...entry, target, sources, reviewedTree: true } : entry)));
  };
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const seq = useRef(0);
  const finish = (request: Intent, groups: Group[], error?: Error) => {
    if (!error && groups.length === 1 && groups[0]?.target.recoverRoot && !groups[0].target.drop?.tree) {
      saving(groups[0]);
      return;
    }
    saving(undefined);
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
          // A pasted item always gets a local review before even its name
          // can leave the tab. Recheck a chosen private destination once.
          const confirmPaste = head.reviewDestination === "paste" && !head.reviewedTree;
          if (!tree && !confirmPaste && (labelled || (!folder && (result.audience === "self" || result.audience === "account")))) {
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
  const add = (
    sources: SourceEntry[],
    target: UploadTarget,
    reviewDestination: "picker" | "drop" | "paste" = "picker",
    reviewedTree = false,
  ) => {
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
        pasted={head.reviewDestination === "paste"}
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
              <Select
                aria-label={"Action for " + c.name}
                value={choices[c.key] ?? "keep"}
                onValueChange={(nextValue) => setChoices({ ...choices, [c.key]: nextValue as Choice })}
              >
                <option value="keep">Keep both</option>
                {!c.directory && c.existing?.versionId && c.existing.matches === 1 && (!head.target.drop || c.existing.audience) && (
                  <option value="replace">Replace as new version</option>
                )}
                <option value="skip">Skip</option>
              </Select>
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
  if (head && prepare) {
    dialog = <PrepareFolder group={prepare} finish={(g) => finish(head, g ? [g] : [])} />;
  }
  return {
    uploads: { ...uploads, add, drop: (sources: SourceEntry[], target: UploadTarget) => add(sources, target, "drop") },
    review,
    dialog,
    checking: !!head && !check && area === undefined,
  };
}

/** After any collision and cost review, bind the final destination to
 * the original folder. No source bytes are sent during this step. */
function PrepareFolder({ group, finish }: { group: Group; finish: (ready?: Group) => void }) {
  const client = useClient();
  const [progress, show] = useState(0);
  const [issue, fail] = useState("");
  const [attempt, retry] = useState(0);
  const control = useRef<AbortController | null>(null);
  const count = group.sources.filter((entry) => entry.file).length;
  const done = useRef(finish);
  useLayoutEffect(() => { done.current = finish; });
  useEffect(() => {
    const ac = new AbortController();
    control.current = ac;
    const { target, sources } = group;
    const run = async () => {
      const { recoverRoot, drop, ...place } = target;
      if (!drop || !recoverRoot) throw new Error();
      const manifest = await folderManifest(sources, drop.nonce, {
        signal: ac.signal,
        originalRoot: recoverRoot,
        progress: (n) => {
          if (!ac.signal.aborted) show(n);
        },
      });
      ac.signal.throwIfAborted();
      const approval = await client.files({
        op: "startFolderTransfer",
        space: target.space ?? "workspace",
        drop,
        name: manifest.root,
        fingerprint: manifest.fingerprint,
        bytes: manifest.bytes,
        files: manifest.files.length,
        folders: manifest.slots.folders.size,
        empty: manifest.empty,
      });
      if (!approval.tree) throw new Error();
      if (ac.signal.aborted) {
        // Cancel a receipt created while the dialog was closing. A tab
        // that already took ownership has a different revision.
        const { id, revision } = approval.tree;
        await client.files({ op: "forgetFolderTransfer", id, revision }).catch(() => undefined);
        return;
      }
      done.current({ sources, target: { ...place, drop: approval, slots: manifest.slots } });
    };
    void run().catch((err) => {
      if (!ac.signal.aborted)
        fail(
          err instanceof ClientError && err.status === 429
            ? "Finish or forget another folder upload in Storage to make room for this recovery record."
            : "Couldn’t prepare this folder. Check the original folder, your connection and the destination before trying again.",
        );
    });
    return () => ac.abort();
  }, [group, client, attempt]);
  const cancel = () => {
    control.current?.abort();
    finish();
  };
  return (
    <Modal
      open
      title="Preparing folder recovery"
      onClose={cancel}
      footer={
        <>
          <Button onClick={cancel}>Cancel</Button>
          {issue && (
            <Button
              variant="primary"
              onClick={() => {
                fail("");
                show(0);
                retry((n) => n + 1);
              }}
            >
              Try again
            </Button>
          )}
        </>
      }
    >
      <div className="files-intake">
        <strong dir="auto">{group.sources[0]?.path[0]}</strong>
        {issue ? (
          <p role="alert">{issue}</p>
        ) : (
          <>
            <progress aria-label="Files checked" value={progress} max={Math.max(count, 1)} className="w-full" />
            <p role="status">
              {progress === count
                ? "Saving your recovery information…"
                : "Checking " + progress + " of " + count + " files on this device…"}
            </p>
          </>
        )}
        <p>Uploads start after this check. To resume after a restart, open Storage and choose this folder again.</p>
      </div>
    </Modal>
  );
}
