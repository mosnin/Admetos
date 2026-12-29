import type { BrowsableArchive, ListedEntry } from "./archive";
import type { SavedMessage } from "./message-data";
import script from "./message.worker.ts?worker&url";

import { localReader } from "./local-reader";

export const { warm: warmMessage, read: readMessage } = localReader<SavedMessage>(
  script,
  "Files saved email",
  "Files couldn’t open this message. Check the EML format and size, or download the original to open in your email app.",
);

export function attachmentArchive(message: SavedMessage): BrowsableArchive {
  const entries = new Map<string, ListedEntry>();
  const content = new Map<string, ArrayBuffer>();
  let retained = 0;
  for (const { name, bytes } of message.attachments) {
    entries.set(name, {
      filename: name,
      directory: false,
      uncompressedSize: bytes.byteLength,
      compressedSize: bytes.byteLength,
      compressionMethod: 0,
      encrypted: false,
      symlink: false,
    });
    retained += bytes.byteLength;
    content.set(name, bytes);
  }
  return {
    label: "Attachments",
    entries,
    retained,
    duplicates: new Set(),
    ranged: false,
    read: async (name, limit, request) => {
      request?.throwIfAborted();
      const bytes = content.get(name);
      if (!bytes || bytes.byteLength > (limit ?? 16 * 1024 * 1024)) throw new Error("Attachment unavailable");
      return new Uint8Array(bytes.slice(0));
    },
    close: async () => {
      content.clear();
      entries.clear();
    },
  };
}
