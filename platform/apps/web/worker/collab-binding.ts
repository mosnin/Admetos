import type { FileWorkBinding } from "@admetos/contracts";
import type { CollabPrincipal } from "./shapes";

/** REST requests carry a verified principal. Older deployments may omit
 * task operations. Callers must check each optional method before use. */
export interface CollabBinding extends Partial<FileWorkBinding> {
  request(principal: CollabPrincipal, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
}
