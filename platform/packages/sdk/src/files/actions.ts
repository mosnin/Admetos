import type { FileReference } from "@admetos/contracts";
import { defaultApp, id, origin, validReference } from "./references.js";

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
  const url = new URL("/files", site);
  url.search = new URLSearchParams({ ...params, origin: origin(window.location.origin) }).toString();
  const popup = window.open(url.href, "_blank", "popup,width=920,height=800");
  if (!popup) throw new Error("Allow pop-ups to review this Files action");
  type Result = FilesShareResult | FileReference | null;
  return new Promise<Result>((resolve, reject) => {
    let sent = false,
      finished = false;
    const cancel = mode.product === "create" ? null : "canceled";
    function done(result: Result, error?: unknown) {
      if (finished) return;
      finished = true;
      clearInterval(poll);
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      signal?.removeEventListener("abort", abort);
      if (!popup!.closed) popup!.close();
      if (error) reject(error);
      else resolve(result);
    }
    function receive(e: MessageEvent) {
      if (e.origin !== site || e.source !== popup || !e.data || Object.entries(params).some(([key, val]) => e.data[key] !== val)) return;
      const answer = e.data;
      if (answer.type === "admetos.files.ready" && !sent) {
        sent = true;
        try {
          popup!.postMessage({ ...params, type: "admetos.files.offer", person, ...data }, site);
        } catch (e) {
          done(cancel, e);
        }
        return;
      }
      if (!sent || answer.type !== "admetos.files.result") return;
      if (answer.status === "canceled") return done(cancel);
      if (mode.product === "share") {
        if (answer.status === "granted" || answer.status === "unchanged") done(answer.status);
        return;
      }
      const file = answer.file;
      if (
        answer.status === "saved" &&
        validReference(file) &&
        !file.grant &&
        file.workspace === workspace &&
        file.tracking === "latest" &&
        data.file instanceof File &&
        file.bytes === data.file.size
      ) {
        const { id, urn, name, bytes, mediaType, tracking, versionId } = file;
        done({ id, urn, name, bytes, mediaType, tracking, versionId, workspace });
      }
    }
    const abort = () => done(cancel, signal?.reason ?? new DOMException("Files action canceled", "AbortError"));
    const poll = setInterval(() => {
      if (popup.closed) done(cancel);
    }, 400);
    const timeout = setTimeout(() => done(cancel, new Error("Files action timed out. Check Files before retrying.")), 30 * 60000);
    window.addEventListener("message", receive);
    signal?.addEventListener("abort", abort, { once: true });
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
