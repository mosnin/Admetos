export function objectKey(orgId: string, fileId: string, versionId: string): string {
  return `o/${orgId}/${fileId}/${versionId}`;
}

/** Where a preview of the object `o/<org>/<file>/<version>` lives: beside it, under `p/`. */
export function previewKey(objectKey: string, kind: "thumbnail" | "text"): string {
  return `p/${objectKey.slice(2)}/${kind}`;
}
