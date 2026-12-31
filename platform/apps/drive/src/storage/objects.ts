import type { BlobStore } from "../core/ports.js";

/** Recognize the missing upload handle specifically. A missing credential,
 * dependency or part is not proof that the multipart handle has gone. */
export function multipartGone(error: unknown) {
  if (!(error instanceof Error)) return false;
  if (error.name === "NoSuchUpload") return true;
  return /\bNoSuchUpload\b|\bno such (?:multipart )?upload\b|\b(?:multipart )?upload(?: id)? (?:is missing|does not exist|not found)\b/i.test(
    error.message,
  );
}

/** An invalid ETag means that the acknowledged part set cannot complete.
 * The old multipart handle may still hold bytes and must be aborted. */
export function invalidParts(error: unknown) {
  return error instanceof Error && (error.name === "InvalidPart" || /\bInvalidPart(?:Order)?\b/.test(error.message));
}

/** Older ports expose the full size alongside even a ranged read. Cancel
 * that stream immediately so a metadata probe never consumes the payload. */
export async function storedSize(store: BlobStore, key: string, expected: number) {
  if (store.size) return store.size(key);
  const object = await store.get(key, expected === 0 ? undefined : { offset: 0, length: 1 });
  if (!object) return null;
  await object.body.cancel();
  return object.size;
}
