import { personalReaders } from "../../lib/files-destination";
import type { DropReplies, MoveAccess, ReplacementReview } from "@admetos/contracts";
type Review = Pick<DropReplies["reviewDrop"], "audience" | "access">;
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
export const audienceCount = (n: number, one: string, more = one + "s") => n + " " + (n === 1 ? one : more);

export function ExistingAudience({ access }: { access: ReplacementReview }) {
  const parts = [
    access.direct && audienceCount(access.direct, "direct grant"),
    access.external && audienceCount(access.external, "guest invitation"),
    access.apps && audienceCount(access.apps, "app connection"),
  ].filter(Boolean);
  return parts.length ? <small className="files-replacement-access">A replacement also keeps {parts.join(", ")}.</small> : null;
}

function audienceText(r: Review, workspace: string) {
  switch (r.audience) {
    case "workspace":
      return workspace + " members can edit new files. Agents with Files access can open them.";
    case "team":
      return "Team members have access according to their library roles.";
    case "shared":
      return "The folder owner and people with access to this folder can open new files.";
    case "account":
      return personalReaders + " can open new files.";
    case "self":
      return r.access.some((a) => a.kind !== "shareLock" && a.kind !== "memory")
        ? "New files inherit access from this folder and its parents."
        : "Only you can open new files unless you share them.";
  }
}

export function NewFileAudience({ result, workspace }: { result: Review; workspace: string }) {
  return (
    <>
      <span>{audienceText(result, workspace)}</span>
      {!!result.access.length && (
        <small>
          Folder permissions ·{" "}
          {result.access
            .map((a) => a.count + " × " + names[a.kind] + (a.kind === "shareLock" || a.kind === "memory" ? "" : " (" + a.role + ")"))
            .join(", ")}
        </small>
      )}
    </>
  );
}

export function Changes({ list, add }: { list: MoveAccess[]; add: boolean }) {
  if (!list.length) return null;
  return (
    <div className="files-plan-audience">
      <b>{add ? "Will inherit" : "Will leave"}</b>
      {" · "}
      {list
        .map((a) => a.count + " × " + names[a.kind] + (a.kind === "memory" || a.kind === "shareLock" ? "" : " (" + a.role + ")"))
        .join(", ")}
    </div>
  );
}
