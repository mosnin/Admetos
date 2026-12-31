import type { EditorRoute } from "../../src/lib/files-http";
import { FilesCommand } from "@admetos/contracts";
import { readBodyBytes, readBodyJson } from "@admetos/sdk/body";
import type { MemberRoute, Tasks, Card } from "./scope";
import { answer, badBody, json, type Input } from "./wire";

export async function scan({ drive, c }: MemberRoute<"searchablePdf">, req: Request): Promise<Response> {
  // OCR returns a temporary document to the verified session. Publishing
  // it still requires the ordinary upload, destination and quota checks.
  const n = Number(req.headers.get("content-length"));
  if (req.headers.get("x-files-person") !== c.userId || req.headers.get("x-files-workspace") !== c.orgId)
    return json({ error: "forbidden" }, 403);
  if (req.headers.get("content-type") !== "application/pdf" || !Number.isSafeInteger(n) || n <= 0 || n > 12 * 1024 ** 2)
    return json({ error: "too_large" }, 413);
  const input = await readBodyBytes(req, 12 * 1024 ** 2);
  if (!input.ok) return badBody(input.error);
  const result = await drive.searchablePdf(c, input.value);
  if (!result.ok) return result.code === "blocked" ? json({ error: "blocked" }, 451) : answer(result, () => null);
  return new Response(result.value.slice(), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(result.value.length),
      "content-disposition": "attachment",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}

/** Select the action and byte limit together before parsing the command. */
export async function edit({ drive, c }: MemberRoute<"command">, req: Request, { max, op }: EditorRoute): Promise<Response> {
  const len = Number(req.headers.get("content-length"));
  if (!Number.isSafeInteger(len) || len <= 0 || len > max) return json({ error: "too_large" }, 413);
  const input = await readBodyJson(req, max);
  if (!input.ok) return badBody(input.error);
  const action = FilesCommand.safeParse(input.value);
  if (!action.success || action.data.op !== op) return json({ error: "invalid" }, 400);
  return answer(await drive.command(c, action.data), (v) => v);
}

export async function command(
  { drive, c, people }: MemberRoute<"command" | "referenceIndex">,
  b: Input,
  verifiedEmail?: string,
  tasks?: Tasks,
  fileCard?: Card,
): Promise<Response> {
  const parsed = FilesCommand.safeParse(b);
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const action = parsed.data;
  if (action.op === "saveDraft") return json({ error: "invalid" }, 400);
  if (action.op === "retryUploadCheck") {
    const result = await drive.command(c, action);
    if (!result.ok && result.code === "blocked") return json({ error: "blocked" }, 451);
    return answer(result, (v) => v);
  }
  if (action.op === "linkedItems" || action.op === "openLinked" || action.op === "pinLinked" || action.op === "previewLinked") {
    if (!drive.referenceIndex || !fileCard) return json({ error: "unavailable" }, 503);
    const ids = await drive.referenceIndex(c, action);
    if (!ids.ok) return answer(ids, () => null);
    if (ids.value.length > 8) return json({ error: "invalid" }, 400);
    const cards = (await Promise.all(ids.value.map((urn) => fileCard(urn).catch(() => null)))).flatMap((card) => (card ? [card] : []));
    return answer(await drive.command(c, action, { cards }), (v) => v);
  }
  if (action.op === "fileTasks" || action.op === "taskList" || action.op === "assignTask" || action.op === "unassignTask") {
    if (!tasks?.fileWork) return json({ error: "unavailable" }, 503);
    const role = action.op === "assignTask" && action.assignee !== c.userId ? (await people())?.roles?.get(action.assignee) : undefined;
    if (action.op === "assignTask" && action.assignee !== c.userId && !role) return json({ error: "not_found" }, 404);
    return answer(await tasks.fileWork(c, action, role), (v) => v);
  }
  const user =
    action.op === "access" || action.op === "setLibraryRole" || action.op === "caseGrant"
      ? action.user
      : action.op === "offerHandoff"
        ? action.recipient
        : action.op === "answerHandoff"
          ? action.sender
          : undefined;
  const memberRole = user ? (user === c.userId ? c.role : (await people())?.roles?.get(user)) : undefined;
  const participants =
    action.op === "reviewProject" || action.op === "createProject"
      ? action.project.participants.map((m) => m.userId)
      : action.op === "productShare" || action.op === "sharePeople"
        ? action.recipients.map((r) => r.userId)
        : action.op === "requestApproval"
          ? action.reviewers
          : action.op === "requestRecord"
            ? action.recipients
            : undefined;
  const members = participants?.some((id) => id !== c.userId) ? await people() : undefined;
  return answer(
    await drive.command(c, action, {
      ...(participants
        ? {
            members: participants.flatMap((userId) => {
              const role = userId === c.userId ? c.role : members?.roles?.get(userId);
              return role ? [{ userId, role }] : [];
            }),
          }
        : {}),
      ...(memberRole ? { memberRole } : {}),
      ...(verifiedEmail !== undefined ? { verifiedEmail } : {}),
    }),
    (v) => v,
  );
}
