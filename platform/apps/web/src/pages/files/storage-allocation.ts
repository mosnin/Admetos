import type { DriveStorage } from "@admetos/contracts";
import type { DriveUsageView } from "../../client/types";
import { displayBytes } from "./formats";

export const categoryLabels = {
  saved: "Saved files",
  current: "Current files",
  history: "Older versions",
  trash: "Trash",
  reserved: "Reserved",
} as const;
export type AllocationKey = keyof typeof categoryLabels;
export type AllocationPart = { key: AllocationKey; label: string; bytes: number; percent: number };

/** Usage and the manager's breakdown come from separate requests. Never
 * scale one to the other or mix figures when uploads are still settling. */
export function allocation(usage: DriveUsageView, detail?: DriveStorage) {
  const { quota, bytes, reservedBytes: reserved = 0 } = usage;
  const part = (key: AllocationKey, size: number): AllocationPart => ({
    key,
    label: categoryLabels[key],
    bytes: size,
    percent: quota ? Math.min(100, Math.max(0, (size / quota) * 100)) : 0,
  });
  const stale = !!detail && detail.current + detail.history + detail.trash !== bytes;
  const parts =
    detail && !stale
      ? [part("current", detail.current), part("history", detail.history), part("trash", detail.trash)]
      : [part("saved", bytes)];
  if (reserved > 0) parts.push(part("reserved", reserved));
  const available = Math.max(0, quota - bytes - reserved);
  const writable = Math.max(0, (usage.writesHeld ? Math.min(quota, usage.freeBytes ?? 0) : quota) - bytes - reserved);
  const used = quota ? Math.min(100, ((bytes + reserved) / quota) * 100) : 0;
  const status = !available ? "full" : writable === 0 ? "held" : used >= 90 ? "low" : "open";
  const text =
    displayBytes(bytes) +
    " used of " +
    displayBytes(quota) +
    (reserved > 0 ? ", " + displayBytes(reserved) + " reserved" : "") +
    ", " +
    displayBytes(available) +
    " available" +
    (writable < available ? ", " + displayBytes(writable) + " available for new uploads" : "");
  return { stale, parts, available, writable, used, status, text };
}
