import type { Drive } from "../core/context.js";
import { guardEarlierDestination, publishDrop } from "../drop.js";
import { publishProduct } from "../products.js";
import { publishExcerpts } from "../source-access.js";
import { publishSync } from "../sync.js";
import { abortClaim } from "./abort.js";
import type { UploadClaim } from "./claims.js";
import { publishCopy } from "./copy-proof.js";
import type { Inspection } from "./inspection.js";

export type Origin = "web" | "api" | "recovery";

/** Each specialized upload contributes its own guarded statements. They
 * execute in the publication batch. A failed proof releases only this claim. */
export async function proofStatements(d: Drive, u: UploadClaim, { sha256, mediaType }: Inspection, via: Origin) {
  const stmts: D1PreparedStatement[] = [];
  try {
    if (u.account_copy) stmts.push(...(await publishCopy(d, u, sha256)));
    if (u.drop_review) stmts.push(...(await publishDrop(d, u)));
    else if (
      (via !== "api" || u.web_resume === 1) &&
      u.by_type === "user" &&
      u.folder_id &&
      !u.replace_file_id &&
      !u.product_review &&
      !u.account_copy &&
      !u.sync_review &&
      !u.excerpt_refs
    ) {
      // A stranded completion may come from an earlier Web tab. That client
      // had no web_resume flag, so recovery must apply the same protection.
      stmts.push(guardEarlierDestination(d, u.id));
    }
    if (u.excerpt_refs) stmts.push(...(await publishExcerpts(d, u)));
    if (u.sync_review) stmts.push(...(await publishSync(d, u, sha256)));
    if (u.product_review) stmts.push(...(await publishProduct(d, { ...u, product_review: u.product_review }, sha256, mediaType)));
    return stmts;
  } catch (error) {
    await abortClaim(d, u);
    throw error;
  }
}
