// Separate private service and container pool. No public upload endpoint.
import { containerEndpoint } from "../processor/worker";
export { MediaJob, Capacity } from "../processor/worker";
export default containerEndpoint(["/transcribe"], 128 * 1024 ** 2);
