import type { FilesReplies } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import type { Principal } from "./core/identity.js";
import { usage } from "./storage/usage.js";
import { dayMicros, type Declined } from "./meter.js";

export async function storageHistory(d: Drive, p: Principal, before?: string): Promise<FilesReplies["storageHistory"]> {
  if (p.kind !== "person" || p.guest || !["admin", "owner"].includes(p.role))
    throw new DriveError("forbidden", "Only an owner or admin may review charges");
  const current = await usage(d, p);
  const today = new Date(d.now()).toISOString().slice(0, 10);
  const peak = current.peakToday ?? current.bytes;
  const rows = await d.db
    .prepare(
      "SELECT day,peak_bytes,billed,micros,ledger_id,refusal,attempts FROM storage_day WHERE org_id=? AND day<? ORDER BY day DESC LIMIT 31",
    )
    .bind(p.orgId, before && before < today ? before : today)
    .all<{
      day: string;
      peak_bytes: number;
      billed: "charged" | "free" | "refused" | null;
      micros: number | null;
      ledger_id: string | null;
      refusal: Declined | null;
      attempts: number;
    }>();
  const reservedDrafts = await d.db
    .prepare("SELECT COALESCE(SUM(bytes),0) AS bytes FROM files_draft WHERE org_id=?")
    .bind(p.orgId)
    .first<{ bytes: number }>();
  return {
    personal: p.personal,
    today,
    peak,
    micros: dayMicros(peak),
    reservedDrafts: reservedDrafts?.bytes ?? 0,
    rows: rows.results.slice(0, 30).map((r) => ({
      day: r.day,
      peak: r.peak_bytes,
      state: r.billed ?? "pending",
      micros: r.micros ?? dayMicros(r.peak_bytes),
      estimated: r.micros === null,
      ...(r.ledger_id ? { receipt: r.ledger_id } : {}),
      ...(r.refusal ? { refusal: r.refusal } : {}),
      ...(r.attempts ? { attempts: r.attempts } : {}),
    })),
    ...(rows.results.length > 30 ? { next: rows.results[29]!.day } : {}),
  };
}
