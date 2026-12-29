import { containerEndpoint, MediaJob } from "../processor/worker.js";
export { Capacity } from "../processor/worker.js";

// New instance and disposable filesystem for each untrusted file.
export class InspectionJob extends MediaJob {}
export default containerEndpoint(["/scan"], 512 * 1024 ** 2);
