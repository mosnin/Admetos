// The Web Worker authenticates the session and checks origin before this
// adapter maps signed-in requests to Files operations. The public link
// adapter below accepts only the link subset of the service binding.
import type { DriveService } from "@admetos/contracts";
import { editorRoute } from "../src/lib/files-http";
import type { DriveFolderView } from "../src/client/types";
import { fileClipboard } from "./files-clipboard";
import { sha256url } from "./seal";
import { driveCallerOf } from "./shapes";
import type { SessionRecord } from "./vault";
import { changeItem } from "./files/changes";
import { command, edit, scan } from "./files/commands";
import { directory } from "./files/directory";
import { pick } from "./files/picker";
import { readItem } from "./files/reads";
import type { Card, Openers, People, Recipient, Tasks } from "./files/scope";
import { uploads } from "./files/uploads";
import { body, json, segments } from "./files/wire";

export { requestApi } from "./files/links";

/** Dispatch a Files request in the current workspace. The shell has checked
 * the session and same-origin writes. An unavailable directory of people
 * leaves shared items identified by ID. Other paths return null. */
export async function driveApi(
  req: Request,
  drive: DriveService | undefined,
  record: SessionRecord,
  url: URL,
  sessionKey: string,
  people: People = async () => null,
  openers: Openers = async () => null,
  recipient: Recipient = async () => null,
  tasks?: Tasks,
  fileCard?: Card,
): Promise<Response | null> {
  const p = url.pathname;
  if (p !== "/api/drive" && !p.startsWith("/api/drive/")) return null;
  if (!drive) return json({ error: "pending", waitingOn: "Files service binding (ADR 0053)" }, 501);
  const c = driveCallerOf(record);
  if (!c)
    return req.method === "GET" && p === "/api/drive"
      ? json({ folder: null, items: [], path: [] } satisfies DriveFolderView)
      : json({ error: "not_found" }, 404);
  // Never accept the browser's own assertion about device approval. Scope
  // the verified session to this user, workspace and purpose before RPC.
  if (record.sid) c.filesSession = await sha256url(JSON.stringify(["files.session.v1", c.orgId, c.userId, record.sid]));
  const viewer = { id: record.sub, name: record.name };
  const workspace = { id: c.orgId, name: record.org?.name ?? "" };
  const seg = segments(p.slice("/api/drive".length));
  if (!seg) return json({ error: "not_found" }, 404);

  const member = { drive, c, seg, url, viewer, workspace, people };
  const [resource] = seg;
  const singleSegment = seg.length === 1;
  const selecting = req.method === "POST" && singleSegment && resource === "selection";
  if ((req.method === "GET" && !seg.length) || selecting) return directory(member, req, fileClipboard(sessionKey, c.filesSession), tasks);
  if (req.method === "GET") {
    if (resource === "uploads" && seg.length === 2) return uploads(member, sessionKey).status();
    return readItem(member, req, openers, record.emailVerified === true);
  }
  if (req.method !== "POST") return json({ error: "not_found" }, 404);

  // Select a body format and a byte budget before consuming the stream.
  if (resource === "scans" && singleSegment) return scan(member, req);
  if (resource === "uploads" && !singleSegment) return uploads(member, sessionKey).write(req);
  const editor = singleSegment && editorRoute(resource);
  if (editor) return edit(member, req, editor);
  const b = await body(req);
  if (b instanceof Response) return b;

  if (resource === "actions" && singleSegment)
    return command(member, b, record.emailVerified === true ? record.email : undefined, tasks, fileCard);
  // A queue may outlive the page that created it. The actor can only narrow
  // the current session. It is never used to determine who is signed in.
  if (b.actor !== undefined) {
    const actor = b.actor as { workspace?: unknown; person?: unknown } | null;
    if (!actor || actor.workspace !== c.orgId || actor.person !== c.userId) return json({ error: "forbidden" }, 403);
  }

  if (resource === "transfers" && seg.length === 2) return uploads(member, sessionKey).resume(b);
  if (resource === "uploads" && singleSegment) return uploads(member, sessionKey).start(b);
  if (resource === "picker" && singleSegment) return pick(member, b, recipient);
  return changeItem(member, b);
}
