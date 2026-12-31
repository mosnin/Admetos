/** Files in another Admetos product. The picker runs in a browser at the
 * registered product origin. Keep the API client and its grants server-side. */
// Keep this surface explicit. A product can import this as native ESM
// without a bundler, runtime schemas or access to the private Worker.
export type { FileReference } from "@admetos/contracts";
export { filesUrl, filesReferenceUrl } from "./files/references.js";
export {
  pickFile,
  pickFiles,
  pickFolder,
  validatePickerRules,
  matchesPicker,
  type PickerOptions,
  type SelectionResult,
} from "./files/picker.js";
export {
  createInFiles,
  shareInFiles,
  takeFileAction,
  takeFileTemplate,
  type FilesActionOptions,
  type CreateInFilesOptions,
  type ShareInFilesOptions,
  type FilesShareResult,
} from "./files/actions.js";
export { filesClient, type FolderInput, type FileMetadata } from "./files/client.js";
export { FilesError, type FilesClientOptions } from "./files/transport.js";
export type { UploadInput } from "./files/uploads.js";
export { startFileChanges, canApplyFileChanges, type FileCheckpoint, type SelectionPage, type SelectionUpdate } from "./files/changes.js";
export { launcherName, portableDeviceName, privateDeviceName } from "./file-device-names.js";
