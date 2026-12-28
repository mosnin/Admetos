import { containerEndpoint, IsolatedPreview } from "../processor/worker.js";

// New instance and disposable filesystem for each untrusted file.
export class IsolatedInspection extends IsolatedPreview {}
export default containerEndpoint(["/scan"], 512 * 1024 ** 2);
