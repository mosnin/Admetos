import { useMemo, useState } from "react";
import type { DriveUsageView } from "../../client/types";
import { folderPlan } from "../../lib/folder-plan";
import type { DropReplies, MoveAccess, ReplacementReview } from "@admetos/contracts";
import { Button, Modal } from "../../components/ui";
import type { UploadTarget } from "../../lib/upload";
import type { SourceEntry } from "../../lib/file-drop";
import { displayBytes } from "./formats";
import { useOrganizer } from "./organization";
import { SymbolIcon } from "./symbol";

type Review = DropReplies["reviewDrop"];
const names: Record<MoveAccess["kind"], string> = {
  person: "person",
  team: "team",
  workspace: "workspace",
  guest: "guest invitation",
  link: "anyone with a link",
  agent: "agent",
  memory: "agent memory enabled",
  shareLock: "managers control sharing",
};
const count = (n: number, one: string, more = one + "s") => n + " " + (n === 1 ? one : more);

export function ExistingAudience({ access }: { access: ReplacementReview }) {
  const parts = [
    access.direct && count(access.direct, "direct grant"),
    access.external && count(access.external, "guest invitation"),
    access.apps && count(access.apps, "app connection"),
  ].filter(Boolean);
  return parts.length ? <small className="files-replacement-access">A replacement also keeps {parts.join(", ")}.</small> : null;
}

function audienceText(r: Review, workspace: string) {
  switch (r.audience) {
    case "workspace":
      return workspace + " members can edit new files.";
    case "team":
      return "Team members have access according to their library roles.";
    case "shared":
      return "The folder owner and people with access to this folder can open new files.";
    case "self":
    case "account":
      return r.access.some((a) => a.kind !== "shareLock" && a.kind !== "memory")
        ? "New files inherit access from this folder and its parents."
        : "Only you can open new files unless you share them.";
  }
}

export function DropReview({
  target,
  sources,
  storage,
  result,
  onClose,
  onChoose,
}: {
  target: UploadTarget;
  sources: SourceEntry[];
  storage?: DriveUsageView;
  result: Review | null;
  onClose: () => void;
  onChoose: (target: UploadTarget, sources: SourceEntry[]) => void;
}) {
  const { workspace, personal, spaceName } = useOrganizer();
  const [here, choose] = useState(!!result);
  const privateName = personal ? "My files" : "Only me";
  const files = sources.filter((s) => s.file).length;
  const total = sources.reduce((n, s) => n + (s.file?.size ?? 0), 0);
  const [mode, pick] = useState<"split" | "skip">();
  const [limit, more] = useState(10);
  const privateRoot = !target.folder && (result?.audience === "self" || result?.audience === "account");
  const levels = here && result ? result.levels : (result?.rootLevels ?? 31);
  const plan = useMemo(() => folderPlan(sources, levels), [sources, levels]);
  const selected = !plan.changes.length ? sources : mode === "split" ? plan.split : mode === "skip" ? plan.fits : undefined;
  const projected = storage
    ? storage.bytes + (storage.reservedBytes ?? 0) + (selected ?? sources).reduce((sum, f) => sum + (f.file?.size ?? 0), 0)
    : 0;
  const switchTo = (current: boolean) => {
    choose(current);
    pick(undefined);
    more(10);
  };
  const items = Array.from(new Set(sources.map((s) => s.path[0] ?? s.file!.name)));
  const label = result?.name ?? spaceName(target.space);
  const confirm = () => {
    if (!selected?.length) return;
    if (here && result) onChoose({ ...target, drop: result.approval }, selected);
    else onChoose({ space: personal ? "workspace" : "private", folder: null }, selected);
  };
  return (
    <Modal
      open
      title="Review upload"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!selected?.length} onClick={confirm}>
            {here && !privateRoot ? "Upload here" : "Upload privately"}
          </Button>
        </>
      }
    >
      <div className="files-drop-review">
        <div className="files-drop-sources">
          <SymbolIcon name="upload" size={20} />
          <div>
            <strong dir="auto">
              {items.slice(0, 2).join(", ")}
              {items.length > 2 ? " +" + (items.length - 2) : ""}
            </strong>
            <small>
              {[files && count(files, "file"), plan.folders > 0 && count(plan.folders, "folder"), displayBytes(total)]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </div>
        </div>
        <fieldset>
          <legend>
            {privateRoot ? "Destination in " : "Choose a destination in "}
            <bdi>{workspace}</bdi>
          </legend>
          {result ? (
            <label data-chosen={here}>
              {!privateRoot && <input type="radio" name="drop-area" value="here" checked={here} onChange={() => switchTo(true)} />}
              <span>
                <strong dir="auto">{label}</strong>
                <span>{audienceText(result, workspace)}</span>
                {!!result.access.length && (
                  <small>
                    Folder permissions ·{" "}
                    {result.access
                      .map(
                        (a) => a.count + " × " + names[a.kind] + (a.kind === "shareLock" || a.kind === "memory" ? "" : " (" + a.role + ")"),
                      )
                      .join(", ")}
                  </small>
                )}
              </span>
            </label>
          ) : (
            <p role="alert">Couldn’t verify who can open files here. Try again or choose your private folder.</p>
          )}
          {!privateRoot && (
            <label data-chosen={!here}>
              <input type="radio" name="drop-area" value="private" checked={!here} onChange={() => switchTo(false)} />
              <span>
                <strong>{privateName}</strong>
                <span>Only you can open new files unless you share them.</span>
              </span>
            </label>
          )}
        </fieldset>
        {plan.deepest > 0 && (
          <div className="files-folder-plan">
            <p>
              {count(plan.deepest, "folder level")} selected · {levels} available here
            </p>
            {!!plan.changes.length && (
              <fieldset>
                <legend>
                  {count(plan.changes.length, "path")} {plan.changes.length === 1 ? "is" : "are"} too deep
                </legend>
                <p>
                  Nothing has been uploaded.{" "}
                  {plan.split
                    ? "Check where each branch would start. Folders with matching names stay separate."
                    : "Choose a shallower destination or select fewer folders."}
                </p>
                <details>
                  <summary>
                    {plan.split ? "Review path changes" : "Review skipped paths"} ({plan.changes.length})
                  </summary>
                  <ol tabIndex={0} aria-label="Affected paths">
                    {plan.changes.slice(0, limit).map(({ from, to }, i) => (
                      <li key={i}>
                        <bdi>{from}</bdi>
                        {to && (
                          <strong>
                            → <bdi>{to}</bdi>
                          </strong>
                        )}
                      </li>
                    ))}
                  </ol>
                  {plan.changes.length > limit && (
                    <Button size="sm" onClick={() => more((n) => n + 50)}>
                      Show more paths
                    </Button>
                  )}
                </details>
                {plan.split && (
                  <label data-chosen={mode === "split"}>
                    <input type="radio" name="paths" value="split" checked={mode === "split"} onChange={() => pick("split")} />
                    <span>
                      <strong>Split into shorter paths</strong>
                      <span>Keep all files. Create {count(plan.splitFolders!, "folder")} using the new paths shown above.</span>
                    </span>
                  </label>
                )}
                {!!plan.fits.length && (
                  <label data-chosen={mode === "skip"}>
                    <input type="radio" name="paths" value="skip" checked={mode === "skip"} onChange={() => pick("skip")} />
                    <span>
                      <strong>Skip {count(plan.changes.length, "path")}</strong>
                      <span>Upload {count(plan.fits.length, "item")} without changing the path{plan.fits.length===1?"":"s"}.</span>
                    </span>
                  </label>
                )}
              </fieldset>
            )}
            {storage && (
              <small aria-live="polite">
                Up to {displayBytes(projected)} of {displayBytes(storage.quota)} after upload, including reservations.
              </small>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
