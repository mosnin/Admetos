import type { FileReference, FolderReference } from "@admetos/contracts";

export const defaultApp = "https://admetos.si";

/** The public deployment shares the Accounts host. Custom deployments may use a dedicated host. */
export function filesPage(site: string) {
  const base = origin(site);
  return new URL(base === defaultApp ? "/dashboard/files" : "/files", base);
}
export const fileId = /^fil_[a-zA-Z0-9]{16,40}$/;
export const folderId = /^fld_[a-zA-Z0-9]{16,40}$/;
export const grantId = /^fga_[a-z0-9]{32}$/;
export function grantPath(id: string) {
  if (!grantId.test(id)) throw new TypeError("Invalid app selection");
  return "selections/" + id;
}
export const versionId = /^ver_[a-zA-Z0-9]{16,40}$/;

export function origin(value: string) {
  const u = new URL(value);
  if (u.protocol !== "https:" || u.origin !== value) throw new TypeError("Pass an exact HTTPS origin");
  return value;
}

export function id(value: string, type: "file" | "folder") {
  const prefix = "urn:admetos:drive:" + type + ":";
  const raw = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  if (!(type === "file" ? fileId : folderId).test(raw)) throw new TypeError("Invalid " + type + " reference");
  return raw;
}

/** A durable deep link, carrying no access grant. */
export function filesUrl(
  reference: string | Pick<FileReference, "urn" | "versionId" | "tracking" | "workspace"> | FolderReference,
  webOrigin = defaultApp,
): string {
  const urn = typeof reference === "string" ? reference : reference.urn;
  const url = filesPage(webOrigin);
  if (urn.startsWith("urn:admetos:drive:folder:") || urn.startsWith("fld_")) url.searchParams.set("folder", id(urn, "folder"));
  else url.searchParams.set("item", "urn:admetos:drive:file:" + id(urn, "file"));
  if (typeof reference !== "string" && reference.workspace) url.searchParams.set("workspace", reference.workspace);
  if (typeof reference !== "string" && "versionId" in reference && reference.tracking !== "latest") {
    if (!versionId.test(reference.versionId)) throw new TypeError("Invalid version id");
    url.searchParams.set("version", reference.versionId);
  }
  return url.toString();
}

export function validReference(value: unknown): value is FileReference {
  const f = value as FileReference | null;
  return (
    !!f &&
    typeof f.id === "string" &&
    fileId.test(f.id) &&
    f.urn === "urn:admetos:drive:file:" + f.id &&
    typeof f.versionId === "string" &&
    versionId.test(f.versionId) &&
    (f.tracking === undefined || f.tracking === "latest" || f.tracking === "keep") &&
    typeof f.name === "string" &&
    typeof f.mediaType === "string" &&
    Number.isSafeInteger(f.bytes) &&
    f.bytes >= 0
  );
}

/** A consent screen to pin an installed app's record in the person's own
 * library. The app must already publish an audience-aware card to Events. */
export function filesReferenceUrl(urn: string, workspace: string, webOrigin = defaultApp) {
  if (
    !/^urn:admetos:[a-z][a-z0-9-]{1,39}:[a-z][a-z0-9_]{0,39}:[A-Za-z0-9._~-]{1,128}$/.test(urn) ||
    urn.startsWith("urn:admetos:drive:") ||
    !/^org_[a-zA-Z0-9_-]{1,100}$/.test(workspace)
  )
    throw new TypeError("Supply an Admetos record URN and workspace");
  const url = filesPage(webOrigin);
  url.search = new URLSearchParams({ reference: urn, workspace }).toString();
  return url.href;
}
