import type { FileReference } from "@admetos/contracts";
import { defaultApp, filesPage, id, origin, validReference } from "./references.js";
import { filesWindow } from "./window.js";

/** Browser actions initiated by a registered drive:app installation. File
 * contents, recipients and person identifiers only cross the authenticated
 * windows, never the URL. Neither action issues a grant to the calling app. */
export interface FilesActionOptions {
  app: string;
  workspace: string;
  person: string;
  webOrigin?: string;
  signal?: AbortSignal;
}
export interface CreateInFilesOptions extends FilesActionOptions {
  /** A registered fileActions.create id. */
  action: string;
  file: File;
  /** Set only for a template opened by Files or a derivative of a pinned tool selection.
   * Response IDs are non-secret resource identifiers, never access tokens. */
  material?: import("@admetos/contracts").FileProductInput;
}
export interface ShareInFilesOptions extends FilesActionOptions {
  fileId: string;
  /** Suggestions only. The person can remove or change every recipient. */
  recipients?: import("@admetos/contracts").ProductRecipient[];
}
export type FilesShareResult = "granted" | "unchanged" | "canceled";
export async function createInFiles(options: CreateInFilesOptions): Promise<FileReference | null> {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(options.action) || !(options.file instanceof File) || options.file.size > 5 * 1024 ** 3)
    throw new TypeError("Supply a supported file and declared creation action");
  const m = options.material;
  if (
    m &&
    !(m.kind === "template"
      ? /^tpl_[a-zA-Z0-9]{24}$/.test(m.ticket) && (m.responseId === undefined || /^[a-zA-Z0-9_-]{1,96}$/.test(m.responseId))
      : m.kind === "derivative" && /^fga_[a-z0-9]{32}$/.test(m.grant) && /^ver_[a-zA-Z0-9]{16,40}$/.test(m.version))
  )
    throw new TypeError("Invalid Files template or derivative");
  return productWindow(
    options,
    { product: "create", action: options.action },
    { file: options.file, ...(m ? { material: m } : {}) },
  ) as Promise<FileReference | null>;
}
export async function shareInFiles(options: ShareInFilesOptions): Promise<FilesShareResult> {
  const recipients = options.recipients ?? [];
  if (
    !Array.isArray(recipients) ||
    recipients.length > 8 ||
    recipients.some(
      (r) =>
        !r || typeof r.userId !== "string" || !r.userId || r.userId.length > 100 || !["viewer", "commenter", "editor"].includes(r.role),
    ) ||
    new Set(recipients.map((r) => r.userId)).size !== recipients.length
  )
    throw new TypeError("Choose up to eight distinct workspace members");
  return productWindow(
    options,
    { product: "share" },
    { id: id(options.fileId, "file"), recipients: recipients.map(({ userId, role }) => ({ userId, role })) },
  ) as Promise<FilesShareResult>;
}

function productWindow(
  options: FilesActionOptions,
  mode: { product: "create"; action: string } | { product: "share" },
  data: Record<string, unknown>,
) {
  const { signal, app, workspace, person } = options;
  if (
    !/^[a-z][a-z0-9-]{1,39}$/.test(app) ||
    !/^org_[a-zA-Z0-9_-]{1,96}$/.test(workspace) ||
    typeof person !== "string" ||
    !person ||
    person.length > 100
  )
    throw new TypeError("Use the registered app and current workspace and person");
  signal?.throwIfAborted();
  const request = crypto.randomUUID();
  const site = origin(options.webOrigin ?? defaultApp);
  const params = { ...mode, app, workspace, request };
  const url = filesPage(site);
  url.search = new URLSearchParams({ ...params, origin: origin(window.location.origin) }).toString();
  type Result = FilesShareResult | FileReference | null;
  const cancel = mode.product === "create" ? null : "canceled";
  let sent = false;
  return filesWindow<Result>({
    purpose: "offer",
    url,
    signal,
    match: params,
    cancel,
    receive(answer, send) {
      if (answer.type === "admetos.files.ready" && !sent) {
        sent = true;
        send({ ...params, type: "admetos.files.offer", person, ...data });
        return;
      }
      if (!sent || answer.type !== "admetos.files.result") return;
      if (answer.status === "canceled") return cancel;
      if (mode.product === "share") {
        if (answer.status === "granted" || answer.status === "unchanged") return answer.status;
        return;
      }
      const file = answer.file;
      if (
        answer.status === "saved" &&
        validReference(file) &&
        file.grant === undefined &&
        file.workspace === workspace &&
        file.tracking === "latest" &&
        data.file instanceof File &&
        file.bytes === data.file.size
      ) {
        const { id, urn, name, bytes, mediaType, tracking, versionId } = file;
        return { id, urn, name, bytes, mediaType, tracking, versionId, workspace };
      }
    },
  });
}

/** Remove the identifier from the fragment. Use openAction on the
 * product server to verify the person, workspace and registered action.
 * The identifier is never a bearer credential. */
export function takeFileAction(): string | null {
  const url = new URL(window.location.href);
  const match = /^#admetosFile=(fga_[a-z0-9]{32})$/.exec(url.hash);
  if (!match) return null;
  url.hash = "";
  window.history.replaceState(window.history.state, "", url.href);
  return match[1]!;
}

/** Read a two-hour, single-use suggestion for a template or form. Strip it
 * before loading analytics or navigating. The app receives no file access or
 * identifying information about the destination. */
export function takeFileTemplate(): { action: string; ticket: string } | null {
  const url = new URL(window.location.href);
  const match = /^#admetosTemplate=([a-z][a-z0-9-]{1,39})\.(tpl_[A-Za-z0-9]{24})$/.exec(url.hash);
  if (!match) return null;
  url.hash = "";
  window.history.replaceState(window.history.state, "", url.href);
  return { action: match[1]!, ticket: match[2]! };
}
