import { DriveError } from "../core/context.js";
import type { SpaceKind } from "../core/rows.js";

export interface UploadRow {
  web_resume: number;
  start_key: string | null;
  completing_at: number | null;
  account_copy: string | null;
  sync_review: string | null;
  drop_review: string | null;
  excerpt_refs: string | null;
  product_review: string | null;
  proposal_id: string | null;
  app_grant: string | null;
  guest_invite: string | null;
  scan_wait: number;
  scan_attempts: number;
  requires_engine: number;
  id: string;
  org_id: string;
  token_hash: string;
  space_kind: SpaceKind;
  space_ref: string;
  folder_id: string | null;
  name: string;
  declared_type: string | null;
  bytes: number;
  parts: number;
  parts_revision: number;
  replace_file_id: string | null;
  base_version_id: string | null;
  file_id: string;
  version_id: string;
  object_key: string;
  store_upload_id: string | null;
  head_hex: string | null;
  status: "open" | "completing" | "completed" | "aborted";
  by_type: "user" | "agent" | "app" | "link";
  by_id: string;
  by_role: "owner" | "admin" | "member" | null;
  trace_id: string | null;
  expires_at: number;
}

export function waitingForCheck(u: UploadRow) {
  return (
    u.status === "completing" && u.scan_wait === 1 && u.web_resume === 1 && u.by_type === "user" && !!u.start_key && !u.replace_file_id
  );
}

export function heldCheck() {
  return new DriveError("inspection_held", "All parts received. Review the safety check in Storage.");
}

export function nextCheck(u: UploadRow) {
  if (u.scan_attempts < 1 || u.scan_attempts >= 6 || u.completing_at === null) return;
  const next = u.completing_at + 15_000 * 2 ** (u.scan_attempts - 1);
  return next < u.expires_at ? next : undefined;
}

export class PendingScan extends DriveError {}
