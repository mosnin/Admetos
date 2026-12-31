import type { DriveItem, DrivePlace } from "../../../client/types";
import type { ClipboardItems } from "../tab-clipboard";
import type { ArchivePlan } from "@admetos/contracts";

export type Role = "viewer" | "commenter" | "editor";

export type Delivery =
  | { kind: "share"; items: DriveItem[]; member?: string; role?: Role }
  | { kind: "copy" | "move" | "shortcut"; items: DriveItem[]; to: DrivePlace; name: string; source?: ClipboardItems };

export type InquiryInput = { topic?: string; items: DriveItem[]; question?: string; highlights?: boolean; group?: boolean };

export type DownloadRequest = { ids: string[]; plan?: ArchivePlan };

export function partUrl(plan: ArchivePlan, part: number) {
  return "/api/drive/archive/" + encodeURIComponent(plan.id) + "/" + part;
}
