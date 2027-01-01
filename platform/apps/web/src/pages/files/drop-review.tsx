import { Upload as JigUpload } from "@orbit/core/icons";
import { RadioGroup, RadioGroupItem } from "../../../.apollo/build/controls";
import { personalReaders, rootName, personalRoot } from "../../lib/files-destination";
import { useMemo, useState } from "react";
import type { DriveUsageView } from "../../client/types";
import { folderRoot } from "../../lib/folder-transfer";
import { folderPlan } from "../../lib/folder-plan";
import type { DropReplies } from "@admetos/contracts";
import { Button, CheckField, Modal } from "../../components/ui";
import type { UploadTarget } from "../../lib/upload";
import type { SourceEntry } from "../../lib/file-drop";
import { displayBytes } from "./formats";
import { useOrganizer } from "./organizer";
import { usePastedSelection } from "./paste-files";

import { NewFileAudience, audienceCount as count } from "./save-audience";
type Review = DropReplies["reviewDrop"];
export function DropReview({
  target,
  sources: entries,
  pasted = false,
  storage,
  result,
  onClose,
  onChoose,
}: {
  target: UploadTarget;
  sources: SourceEntry[];
  pasted?: boolean;
  storage?: DriveUsageView;
  result: Review | null;
  onClose: () => void;
  onChoose: (target: UploadTarget, sources: SourceEntry[]) => void;
}) {
  const { workspace, personal, spaceName } = useOrganizer();
  const { sources, controls, invalid } = usePastedSelection(entries, pasted);
  const [here, choose] = useState(!!result);
  const privateName = rootName(personal);
  const files = sources.filter((s) => s.file).length;
  const total = sources.reduce((n, s) => n + (s.file?.size ?? 0), 0);
  const [mode, pick] = useState<"split" | "skip">();
  const [limit, more] = useState(10);
  const [recover, remember] = useState(true);
  const privateRoot = !target.folder && (result?.audience === "self" || result?.audience === "account");
  const levels = here && result ? result.levels : (result?.rootLevels ?? 31);
  const plan = useMemo(() => folderPlan(sources, levels), [sources, levels]);
  const recoverRoot = !result?.folderRecovery || plan.changes.length || files < 2 ? undefined : folderRoot(sources, storage?.maxFileBytes);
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
    if (invalid || !selected?.length) return;
    const recovery = recover && recoverRoot ? { recoverRoot } : {};
    if (here && result) onChoose({ ...target, ...recovery, drop: result.approval }, selected);
    else onChoose({ space: personalRoot(personal), folder: null, ...recovery }, selected);
  };
  return (
    <Modal
      open
      title={pasted ? (entries.length === 1 ? "Upload pasted file" : "Upload pasted files") : "Review upload"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={invalid || !selected?.length} onClick={confirm}>
            {here && !privateRoot ? "Upload here" : personal ? "Upload to My files" : "Upload privately"}
          </Button>
        </>
      }
    >
      <div className="files-drop-review">
        {controls ?? (
          <div className="files-drop-sources">
            <JigUpload aria-hidden size={20} />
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
        )}
        {recoverRoot && (
          <CheckField className="files-tree-option" checked={recover} onChange={(e) => remember(e.target.checked)} aria-label="Allow folder recovery" label={<><span>
              <strong>Resume this folder after a restart</strong>
              <span>
                Files keeps the folder name, progress and a fingerprint for up to 24 hours. Choose the folder again on this device to
                continue.
              </span>
            </span></>} />
        )}
        <fieldset>
          <legend>
            {privateRoot ? "Destination in " : "Choose a destination in "}
            <bdi>{workspace}</bdi>
          </legend>
          <RadioGroup name="drop-area" aria-label="Upload destination" value={here ? "here" : "private"} onValueChange={v => switchTo(v === "here")}>
          {result ? (
            <label data-chosen={here}>
              {!privateRoot && <RadioGroupItem value="here" />}
              <span>
                <strong dir="auto">{label}</strong>
                <NewFileAudience result={result} workspace={workspace} />
              </span>
            </label>
          ) : (
            <p role="alert">Couldn’t verify who can open files here. Try again or choose {privateName}.</p>
          )}
          {!privateRoot && (
            <label data-chosen={!here}>
              <RadioGroupItem value="private" />
              <span>
                <strong>{privateName}</strong>
                <span>{personal ? personalReaders + " can open new files." : "Only you can open new files unless you share them."}</span>
              </span>
            </label>
          )}
          </RadioGroup>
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
                <RadioGroup name="paths" aria-label="Long paths" value={mode ?? ""} onValueChange={v => pick(v as "split" | "skip")}>
                {plan.split && (
                  <label data-chosen={mode === "split"}>
                    <RadioGroupItem value="split" />
                    <span>
                      <strong>Split into shorter paths</strong>
                      <span>Keep all files. Create {count(plan.splitFolders!, "folder")} using the new paths shown above.</span>
                    </span>
                  </label>
                )}
                {!!plan.fits.length && (
                  <label data-chosen={mode === "skip"}>
                    <RadioGroupItem value="skip" />
                    <span>
                      <strong>Skip {count(plan.changes.length, "path")}</strong>
                      <span>
                        Upload {count(plan.fits.length, "item")} without changing the path{plan.fits.length === 1 ? "" : "s"}.
                      </span>
                    </span>
                  </label>
                )}
                </RadioGroup>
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
