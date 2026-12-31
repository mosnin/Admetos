import { FilesSelectionInput, type DriveListing } from "@admetos/contracts";
import type { DriveFolderView } from "../src/client/types";
import { open, seal, sealKey } from "./seal";
import { toDriveItems } from "./shapes";

type References = Extract<FilesSelectionInput, { op: "clipboard" }>;
const lifetime = 10 * 60;
const scope = (session: string) => "files-clipboard:v1:" + session;

export async function readClipboard(input: unknown, secret: string, session: string | undefined) {
  if (!session || !input || typeof input !== "object" || Object.keys(input).length !== 2 || !("ticket" in input)) return null;
  const ticket = input.ticket;
  if (typeof ticket !== "string" || ticket.length > 32768 || !/^[a-zA-Z0-9_-]{16}\.[a-zA-Z0-9_-]+$/.test(ticket)) return null;
  const value = await open<{ refs: References; expires: number }>(await sealKey(secret), scope(session), ticket);
  if (!value || value.expires <= Date.now()) return null;
  const checked = FilesSelectionInput.safeParse(value.refs);
  if (!checked.success || checked.data.op !== "clipboard") return null;
  return { ticket, expires: value.expires, refs: checked.data };
}

/** A sealed list is not a grant. Both the originating user and the tab
 * pasting the references reach Drive with their live session first. The
 * carrier holds no names, descriptions, file data or rights. */
export async function clipboardView(
  listing: DriveListing,
  refs: References,
  session: string,
  secret: string,
  viewer: { id: string; name: string },
  pasted: Awaited<ReturnType<typeof readClipboard>>,
): Promise<DriveFolderView | null> {
  const items = toDriveItems(listing, viewer);
  if (refs.items.length !== items.length || refs.items.some((ref, i) => ref.id !== items[i]?.id)) return null;
  const now = Date.now();
  const expires = pasted?.expires ?? now + lifetime * 1000;
  if (expires <= now) return null;
  const ticket = pasted?.ticket ?? (await seal(await sealKey(secret), scope(session), { refs, expires }, lifetime, now));
  return {
    folder: null,
    path: [],
    items: pasted ? items.map(({ sample, ...rest }) => rest) : [],
    clipboard: { ticket, count: items.length, cut: refs.cut, expires },
  };
}

/** Bind the secret and session once. The directory can validate references
 * and issue a clipboard ticket without seeing the session sealing key. */
export function fileClipboard(secret: string, session?: string) {
  return {
    read: (input: unknown) => readClipboard(input, secret, session),
    view: (
      listing: DriveListing,
      refs: References,
      viewer: { id: string; name: string },
      pasted: Awaited<ReturnType<typeof readClipboard>>,
    ) => (session ? clipboardView(listing, refs, session, secret, viewer, pasted) : null),
  };
}

export type ClipboardPort = ReturnType<typeof fileClipboard>;
