import { useState } from "react";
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
  result,
  onClose,
  onChoose,
}: {
  target: UploadTarget;
  sources: SourceEntry[];
  result: Review | null;
  onClose: () => void;
  onChoose: (target: UploadTarget) => void;
}) {
  const { workspace, personal, spaceName } = useOrganizer();
  const [here, choose] = useState(!!result);
  const privateName = personal ? "My files" : "Only me";
  const files = sources.filter((s) => s.file).length;
  const total = sources.reduce((n, s) => n + (s.file?.size ?? 0), 0);
  const items = Array.from(new Set(sources.map((s) => s.path[0] ?? s.file!.name)));
  const label = result?.name ?? spaceName(target.space);
  const confirm = () => {
    if (here && result) onChoose({ ...target, drop: result.approval });
    else onChoose({ space: personal ? "workspace" : "private", folder: null });
  };
  return (
    <Modal
      open
      title="Review upload"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={confirm}>
            {here ? "Upload here" : "Upload privately"}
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
              {[
                files && count(files, "file"),
                sources.length !== files && count(sources.length - files, "empty folder"),
                displayBytes(total),
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </div>
        </div>
        <fieldset>
          <legend>
            Choose a destination in <bdi>{workspace}</bdi>
          </legend>
          {result ? (
            <label data-chosen={here}>
              <input type="radio" name="drop-area" value="here" checked={here} onChange={() => choose(true)} />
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
          <label data-chosen={!here}>
            <input type="radio" name="drop-area" value="private" checked={!here} onChange={() => choose(false)} />
            <span>
              <strong>{privateName}</strong>
              <span>Only you can open new files unless you share them.</span>
            </span>
          </label>
        </fieldset>
      </div>
    </Modal>
  );
}
