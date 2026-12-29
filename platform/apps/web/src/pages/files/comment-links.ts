import { parseMentions } from "@admetos/collab/mentions";
import type { Who } from "../../client/collab";
import type { AdmetosClient } from "../../client/port";
import { linkPath, parseLink, type Attachment, type FileLink } from "./attachments";

export const commentLimit = 4;
// Parsing base only. Storage and rendering use relative shell links.
const linkOrigin = "https://files.invalid";
export class DiscussionError extends Error {}
export function commentParts(body: string) {
  const lines = body.split("\n");
  const links: FileLink[] = [];
  // Only a trailing block of canonical, same-shell paths is an attachment.
  // Never turn arbitrary comment text or public capabilities into requests.
  while (lines.length && links.length < commentLimit) {
    const line = lines.at(-1)!;
    if (!line.startsWith("/files?workspace=")) break;
    const link = parseLink(line, linkOrigin, "");
    if (!link || line !== linkPath(link) || link.at) break;
    links.unshift(link);
    lines.pop();
  }
  return { text: links.length ? lines.join("\n").trimEnd() : body, links };
}
export function linkedBody(body: string, workspace: string, files: Attachment[]) {
  if (!files.length || files.length > commentLimit || new Set(files.map((f) => f.item.id)).size !== files.length)
    throw new DiscussionError("Choose up to four different files.");
  const lines = files.map(({ item, pin }) => {
    const line = linkPath({ id: item.id, workspace, ...(pin ? { version: item.versionId } : {}) });
    if (!item.versionId || !parseLink(line, linkOrigin, "")) throw new DiscussionError("Choose the files again.");
    return line;
  });
  const result = [body.trim(), ...lines].filter(Boolean).join("\n");
  if (result.length > 10000) throw new DiscussionError("Shorten your comment or remove a file before posting.");
  return result;
}
type Access = "open" | "none" | "unknown";
async function permission(c: AdmetosClient, id: string, who: Who): Promise<Access> {
  try {
    const info = await c.files({ op: "access", id, ...(who.kind === "agent" ? { agent: who.id } : { user: who.id }) });
    return info.role === "none" ? "none" : "open";
  } catch {
    // A commenter may not be allowed to inspect the permissions of others.
    return "unknown";
  }
}
export type CommentCheck = {
  people: { who: Who; room: Access }[];
  unchecked: number;
  files: { id: string; version: number; canShare: boolean; access: Access[] }[];
};
export async function inspectComment(
  c: AdmetosClient,
  host: string,
  body: string,
  files: Attachment[],
  directory: Who[],
  actor: { workspace: string; person: string },
): Promise<CommentCheck> {
  const viewer = await c.viewer();
  if (viewer.person.id !== actor.person || viewer.workspace.id !== actor.workspace)
    throw new DiscussionError("Your account or workspace changed. Open the discussion again.");
  const role = (await c.files({ op: "access", id: host })).role;
  if (role !== "editor" && role !== "commenter") throw new DiscussionError("You no longer have permission to post here.");
  const mentioned = parseMentions(body).filter((id) => id !== actor.person);
  const reviewed = mentioned
    .map((id) => directory.find((v) => v.id === id))
    .filter((v): v is Who => !!v)
    .slice(0, 4);
  const people = await Promise.all(reviewed.map(async (who) => ({ who, room: await permission(c, host, who) })));
  const checks: CommentCheck["files"] = [];
  for (const { item } of files) {
    const id = item.id;
    const [detail, rule] = await Promise.all([c.driveFile(id), c.files({ op: "sharing", id })]);
    const current = detail.item;
    if (
      current.id !== id ||
      current.app !== "drive" ||
      current.trashedAt ||
      detail.external ||
      current.limited ||
      rule.limited ||
      rule.audience?.includes("share") ||
      detail.delivery?.denied.includes("share")
    )
      throw new DiscussionError("A file can’t be linked here. Remove it or review its sharing settings.");
    if (!current.versionId || current.versionId !== item.versionId || current.name !== item.name)
      throw new DiscussionError("A file changed during review. Remove it and choose the current version.");
    const access = await Promise.all(people.map(({ who }) => permission(c, id, who)));
    checks.push({ id, version: detail.version, canShare: rule.canShare, access });
  }
  return { people, unchecked: mentioned.length - people.length, files: checks };
}
