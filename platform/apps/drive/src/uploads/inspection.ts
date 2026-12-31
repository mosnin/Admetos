import { DriveError, type Drive } from "../core/context.js";
import type { ScanVerdict } from "../core/ports.js";
import { builtinScanner } from "../scan.js";
import { sniff } from "../sniff.js";
import { readText } from "../storage/text.js";
import { sha256Bytes, unhex } from "../util.js";
import { abortClaim } from "./abort.js";
import { holdClaim, type Part, type UploadClaim } from "./claims.js";
import { PendingScan } from "./record.js";
import { sealBytes } from "./seal.js";

export interface Inspection {
  sha256: string;
  digests: string;
  verdict: ScanVerdict;
  mediaType: string;
  excerpt: string | null;
  method: "managed" | "basic-stream" | "basic";
}

/** Bind the stored bytes, digest, content type and inspection to one
 * candidate version. No file row or search result exists at this point. */
export async function inspect(d: Drive, u: UploadClaim, parts: Part[]): Promise<Inspection> {
  await sealBytes(d, u, parts);
  // A multipart digest hashes the ordered binary part digests. The
  // original part digests are retained for subsequent range verification.
  const digests = parts.map((p) => p.sha256).join("");
  const sha256 = parts.length === 1 ? digests : await sha256Bytes(unhex(digests));
  const head = unhex(u.head_hex ?? "");
  const mediaType = sniff(head, u.declared_type);
  // An inspector can check the encrypted envelope only. Keep it out of
  // public intake and never silently downgrade an explicit encrypted job.
  if (
    (u.declared_type === "application/x-age" && mediaType !== "application/x-age") ||
    (mediaType === "application/x-age" &&
      (u.by_type !== "user" ||
        u.guest_invite ||
        u.product_review ||
        !(await d.db.prepare("SELECT 1 FROM files_accept_encrypted WHERE org_id=?").bind(u.org_id).first())))
  ) {
    await abortClaim(d, u);
    throw new DriveError("forbidden", "Check encrypted uploads under Devices and transfers");
  }
  const text = await readText(d, u.object_key, mediaType, u.bytes);
  const external = u.by_type === "link" || !!u.guest_invite || !!u.app_grant || !!u.product_review || !!u.account_copy;
  const scanner = d.scanner;
  const required = u.requires_engine === 1 || !!scanner?.managed || !!d.requireScanner;
  let verdict: ScanVerdict;
  try {
    if (required && !scanner?.managed) throw new Error("Scanner required");
    const open = async () => {
      const o = await d.blobs.get(u.object_key);
      if (!o || o.size !== u.bytes) throw new Error("Uploaded bytes unavailable");
      return o.body;
    };
    verdict = await (scanner ?? builtinScanner).scan({
      head,
      mediaType,
      bytes: u.bytes,
      text,
      ...(external || scanner ? { open } : {}),
    });
    if (verdict !== "blocked" && verdict !== "clean") throw new Error("Unknown verdict");
  } catch {
    const web = required && !external && u.web_resume === 1 && !!u.start_key && u.by_type === "user" && !u.replace_file_id;
    if (web || (external && !u.replace_file_id && !u.product_review && !u.account_copy)) {
      await holdClaim(d, u, required, web);
      if (web) throw new PendingScan("inspection_held", "Review the safety check in Storage");
      throw new PendingScan("unavailable", "The submission is awaiting inspection");
    }
    await abortClaim(d, u);
    throw new DriveError("unavailable", "File inspection could not be completed");
  }
  const excerpt = text === null || verdict !== "clean" ? null : text.slice(0, 500);
  return { sha256, digests, mediaType, verdict, excerpt, method: scanner?.managed ? "managed" : external ? "basic-stream" : "basic" };
}
