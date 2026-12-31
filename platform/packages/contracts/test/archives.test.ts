import { describe, expect, it } from "vitest";
import { ArchivedRecord, RecordArchive, RecordInventory, canonicalJson } from "../src/index.js";

const noun = { kind: "note", is: "document", schemaVersion: 1, live: 0, deleted: 0 } as const;
const inventory = { archiveVersion: 1, appId: "notes", orgId: "読書", snapshotId: "closed", kinds: [noun] } as const;
const hash = "sha256:" + "a".repeat(64);

describe("portable record sets", () => {
  it("counts the exact encoded header even when every local kind is empty", () => {
    const bytes = new TextEncoder().encode(canonicalJson(inventory)).length + 1;
    const receipt = { inventory, bytes, digest: hash, recordsDigest: hash };
    expect(RecordArchive.parse(receipt)).toEqual(receipt);
    for (const length of [bytes - 1, bytes + 1, canonicalJson(inventory).length + 1]) {
      expect(RecordArchive.safeParse({ ...receipt, bytes: length }).success).toBe(false);
    }
  });
  it("requires portable workspace ids, distinct nouns and a safe total", () => {
    for (const orgId of ["\u0000", "\n", "\u007f", "\ud800", "x".repeat(129)]) {
      expect(RecordInventory.safeParse({ ...inventory, orgId }).success).toBe(false);
    }
    const kinds = Array.from({ length: 50 }, (_, i) => ({ ...noun, kind: "n" + (i + 10) }));
    expect(RecordInventory.safeParse({ ...inventory, orgId: "𐀀".repeat(64), kinds }).success).toBe(true);
    for (const entries of [[], [noun, noun], [...kinds].reverse(), [...kinds, noun],
        [{ ...noun, live: Number.MAX_SAFE_INTEGER, deleted: 1 }]]) {
      expect(RecordInventory.safeParse({ ...inventory, kinds: entries }).success).toBe(false);
    }
  });
  it("keeps a deletion distinct from absence and rejects adjacent control data", () => {
    const deleted = { subject: "urn:admetos:notes:note:x", version: 2, value: null };
    expect(ArchivedRecord.parse(deleted)).toEqual(deleted);
    for (const patch of [{ version: 0 }, { version: 1 }, { version: 2.5 }, { value: "null" }, { value: [] },
        { actor: "one" }, { viewRevision: 9 }, { installationId: "old" }, { subject: "urn:admetos:notes:note" }]) {
      expect(ArchivedRecord.safeParse({ ...deleted, ...patch }).success).toBe(false);
    }
  });
});
