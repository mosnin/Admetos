import type { MoveReceipt, RelocationCommand, RelocationReplies } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import type { Person } from "./core/identity.js";
import { prepareMove } from "./items/moves.js";
import { reviewMove, type MoveSeal } from "./move-review.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex } from "./util.js";

type Ticket = Omit<MoveReceipt, "proof">;
const stale = () => new DriveError("conflict", "This item or its inherited access changed. Review the move again.");
const lifetime = 30 * 60 * 1000;

function signature(d: Drive, p: Person, request: Ticket, seal: MoveSeal, revision: number | null) {
  const sender = [p.orgId, p.userId, p.personal, p.filesSession];
  return hmacSha256Hex(d.urlSecret, "files.relocation.v1\n" + canonicalJson([sender, request, seal, revision]));
}

// A review describes grants on the two paths, never names or grant IDs.
// Undo uses the very same paths and the revision written by this move.
// Neither receipt authorizes access. Every attempt goes through the normal
// placement, role, label, limited-folder and cycle checks.
export async function handleRelocation(
  d: Drive,
  p: Person,
  command: RelocationCommand,
): Promise<RelocationReplies[keyof RelocationReplies]> {
  if (p.guest || p.consent || !p.filesSession) throw new DriveError("forbidden", "Sign in to Files to review this move.");
  const review = command.op === "reviewMove";
  const input = review ? command : command.receipt;
  const { id, version, name, space, from, folder } = input;
  const undo = !review && command.receipt.undo;
  const expires = review ? d.now() + lifetime : command.receipt.expires;
  if (expires <= d.now() || folder === from) throw stale();
  const target = undo ? from : folder;
  const move = await prepareMove(d, p, id, target);
  if (
    !move ||
    move.org !== p.orgId ||
    move.space !== space ||
    move.name !== name ||
    move.parent !== (undo ? folder : from) ||
    move.trashed ||
    move.version !== version
  )
    throw stale();
  const path = await reviewMove(d, from, folder, d.now());
  if (!path) throw stale();
  if (path.ancestors.includes(id)) throw new DriveError("invalid", "Choose a location outside this folder.");
  const ticket = { id, version, name, space, from, folder, expires, undo };
  const proof = await signature(d, p, ticket, path.seal, move.revision);
  if (review)
    return {
      add: path.add,
      remove: path.remove,
      ...(path.destination ? { name: path.destination } : {}),
      receipt: { ...ticket, proof },
    };
  if (!constantTimeEqual(proof, command.receipt.proof) || expires <= d.now()) throw stale();
  let next: number;
  try {
    next = await move.commit(path.seal);
  } catch (error) {
    if (String(error).includes("upload_target_unavailable")) throw stale();
    throw error;
  }
  if (undo) return { moved: true };
  const reverse = { ...ticket, undo: true };
  return { moved: true, undo: { ...reverse, proof: await signature(d, p, reverse, path.seal, next) } };
}
