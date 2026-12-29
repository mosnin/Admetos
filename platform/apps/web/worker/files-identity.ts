import type { FilesIdentityBinding, FilesWorkspaceList } from "@admetos/contracts";
import type { SessionRecord } from "./vault";
import { sha256url } from "./seal";

/** Stale-tab guard only. Neither this value nor an org in a link confers access. */
export function filesContext(record: SessionRecord) {
  return sha256url(JSON.stringify(["files.tab.v1", record.sid, record.sub, record.org?.id]));
}

export function staleContext() {
  return Response.json({ error: "conflict" }, { status: 409, headers: { "cache-control": "no-store", "x-files-context": "changed" } });
}

export async function checkFilesContext(request: Request, url: URL, record: SessionRecord) {
  const contexts = url.searchParams.getAll("ctx");
  const header = request.headers.get("x-files-context");
  if (header !== null) contexts.push(header);
  if (!contexts.length) return true;
  const current = await filesContext(record);
  return contexts.every((value) => value === current);
}

type Current = { record: SessionRecord; list: FilesWorkspaceList };

/** Every signed-in operation checks current session, role and personal status.
 * The requested workspace always comes from the signed session vault. */
export async function currentFilesIdentity(binding: FilesIdentityBinding, session: SessionRecord, list = false): Promise<Current | null> {
  if (!session.org) return null;
  const fresh = await binding.resolve({
    session: session.sid,
    person: session.sub,
    workspace: session.org.id,
    email: session.email,
    list,
  });
  if (!fresh || fresh.workspace.id !== session.org.id) return null;
  const { workspace, workspaces, verified } = fresh;
  return {
    record: { ...session, org: workspace, emailVerified: verified && session.emailVerified === true, filesChecked: true },
    list: { workspace, workspaces },
  };
}
