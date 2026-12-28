import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import type { DocumentRecord } from "@admetos/contracts";
import type { AdmetosClient } from "../../client/port";
import { openArchive } from "./archive";

const limit = 24 * 1024 * 1024;
const original = "Original.pdf",
  proof = "Consent.json";
const ref = (r: DocumentRecord) => ({ id: r.file, record: r.id, version: r.version });
async function hash(bytes: Uint8Array<ArrayBuffer>) {
  const answer = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(answer), (v) => v.toString(16).padStart(2, "0")).join("");
}
export async function inspectOriginal(client: AdmetosClient, r: DocumentRecord) {
  const bytes = new Uint8Array(await client.driveRead(r.file, { version: r.version, limit }));
  const digest = await hash(bytes);
  if (bytes.length !== r.bytes || digest !== r.sha256) throw new Error("Original unavailable");
  return { digest, bytes };
}

/** A detached receipt keeps the reviewed PDF byte-for-byte identical. Never
 * rebuild the PDF or flatten an existing document signature into a picture. */
export async function downloadSigned(client: AdmetosClient, r: DocumentRecord) {
  const record = await client.files({ op: "exportRecord", ...ref(r) });
  const evidence = new TextEncoder().encode(record.certificate);
  if ((await hash(evidence)) !== record.digest || record.original !== r.sha256) throw new Error("Record unavailable");
  const { bytes } = await inspectOriginal(client, r);
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await zip.add(original, new Uint8ArrayReader(bytes), { level: 0 });
  await zip.add(proof, new Uint8ArrayReader(evidence), { level: 0 });
  const result = await zip.close();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([Uint8Array.from(result)], { type: "application/zip" }));
  link.download = r.name.replace(/\.pdf$/i, "") + " · Signed v" + r.number + ".zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

/** The verifier never renders, trusts or uploads the package. Check the
 * uncompressed bytes of both expected members against the server record. */
export async function verifySigned(client: AdmetosClient, r: DocumentRecord, input: File) {
  if (input.size > limit + 256 * 1024) return false;
  const archive = await openArchive(await input.arrayBuffer());
  try {
    if (archive.entries.size !== 2 || !archive.entries.has(original) || !archive.entries.has(proof)) return false;
    const receipt = await hash(await archive.read(proof, 128 * 1024));
    const digest = await hash(await archive.read(original, limit));
    const result = await client.files({ op: "verifyRecord", ...ref(r), original: digest, certificate: receipt });
    return result.matches;
  } finally {
    await archive.close();
  }
}
