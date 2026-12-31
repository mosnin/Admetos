import type { DriveService } from "@admetos/contracts";

/** Public requests have a link and an address. They have no access to a
 * browser session or its privileged binding operations through this type. */
export type LinkService = Pick<
  DriveService,
  | "abortRequestUpload"
  | "completeRequestUpload"
  | "editLink"
  | "fileRequest"
  | "folderLink"
  | "folderLinkContent"
  | "requestPutPart"
  | "requestUploadStatus"
  | "startEditUpload"
  | "startRequestUpload"
>;
