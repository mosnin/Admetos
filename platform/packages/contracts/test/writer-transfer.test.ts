import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  StoppedTransfer, TransferCursor, TransferPlan, TransferReply, TransferRequest,
  TransferRow, TransferState, TransferWindow, transferChild, transferLimits,
} from "../src/writer-transfer.js";

const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const parent = {
  ownerVersion: 1, geometryVersion: 1, appId: "demo", treeId: id(1), ownerId: id(1), prefix: "",
} as const;
const plan = {
  transferVersion: 1, parent, left: id(2), right: id(3),
  review: { reference: "move-27", maxRows: 128, maxSharedRows: 8 }, maxBytes: 65_536,
} satisfies TransferPlan;
const to = { transferVersion: 1, slot: plan.left, session: "3".repeat(64) } as const;
const sha256 = "0".repeat(64);
const image = { rows: 2, bytes: 6, sha256 };
const counts = { parent: 3, left: 2, right: 2, shared: 1 };
const stamp = "2026-12-27T12:00:00.000Z";
const stop = { plan, attempt: id(4), stoppedAt: stamp, counts, bytes: 8, sharedBytes: 4, left: image, right: image };

describe("private writer transfer v1", () => {
  it("requires new identities and two valid children even before a pre-copy", () => {
    expect(TransferPlan.parse(plan)).toEqual(plan);
    const cut = { at: { home: 1024 }, leftRecords: 4, rightRecords: 5 };
    const first = TransferPlan.parse({ ...plan, cut });
    const left = transferChild(first, "left");
    const next = { ...plan, parent: left, left: id(4), right: id(5) };
    const move = TransferPlan.parse({ ...next, cut: { ...cut, at: { home: 15 } } });
    expect(transferChild(move, "right")).toMatchObject({
      ownerId: id(5), anchorId: id(1), lower: { home: 15 }, upper: { home: 1024 },
    });
    for (const proposed of [
      next, { ...next, cut }, { ...move, right: left.ownerId }, { ...move, left: id(1) },
      { ...first, cut: { ...cut, rightRecords: 125 } }, { ...first, cut: { ...cut, at: { home: 0 } } },
      { ...plan, left: id(4).toUpperCase() }, { ...plan, left: id(1) },
      { ...plan, left: id(3) }, { ...plan, parent: { ...parent, ownerId: id(4), prefix: "1".repeat(24) } },
    ]) expect(TransferPlan.safeParse(proposed).success).toBe(false);
  });

  it("accounts for shared and disjoint bytes and binds the permanent decision to its review", () => {
    const decision = {
      splitVersion: 1, parent, recordedAt: stamp, review: plan.review, counts,
      left: transferChild(plan, "left"), right: transferChild(plan, "right"),
    };
    const observed = { state: "committed", decision, transfer: stop };
    expect(TransferState.parse(observed)).toEqual(observed);
    for (const changed of [
      { ...decision, review: { ...plan.review, reference: "other" } },
      { ...decision, left: { ...decision.left, ownerId: id(9) } },
      { ...decision, counts: { parent: 4, left: 2, right: 2, shared: 0 } },
    ]) expect(TransferState.safeParse({ ...observed, decision: changed }).success).toBe(false);
    for (const v of [
      { ...stop, sharedBytes: 6, bytes: 6 },
      { ...stop, plan: { ...plan, maxBytes: 7 } },
      { ...stop, counts: { ...counts, parent: 2, shared: 2 }, sharedBytes: 6, bytes: 6,
        right: { ...image, sha256: "1".repeat(64) } },
    ]) expect(StoppedTransfer.safeParse(v).success).toBe(false);
  });

  it("uses UTF-8 key order including supplementary characters and measures queue names", () => {
    const rows = [["\ue000","",null,null],["𐀀","猫","é",0]];
    const window = { after: "", through: "𐀀", shared: 1, scanned: 2, sourceBytes: 12, image: { ...image, bytes: 12 } };
    const data = { ...to, kind: "replace", rows, window };
    expect(TransferRequest.parse(data)).toEqual(data);
    for (const invalid of [
      { ...data, rows: [...rows].reverse() }, { ...data, rows: [rows[0],["𐀀","猫","界",0]] },
      { ...data, window: { ...window, scanned: 3 } }, { ...data, window: { ...window, through: "\ue000" } },
      { ...data, rows: [rows[0],["𐀀","猫","é",null]] }, { ...data, kind: "patch", rows: [1,0] },
      { ...data, kind: "patch", rows: [0,32] }, { ...data, kind: "patch", rows: [1,1] },
    ]) expect(TransferRequest.safeParse(invalid).success).toBe(false);
    for (const k of ["", "\0", "\ud800", "\udfff", "é".repeat(2049), JSON.stringify(["admetos",1,"physical-owner"])]) {
      expect(TransferRow.safeParse([k,"",null,null]).success).toBe(false);
    }
  });

  it("bounds both expanded field lengths and the encoded wire including JSON escapes", () => {
    const size = 262_144;
    expect(TransferRow.safeParse(["x","é".repeat(size / 2),null,null]).success).toBe(true);
    expect(TransferRow.safeParse(["x","é".repeat(size / 2 + 1),null,null]).success).toBe(false);
    const escaped = "\u0001".repeat(size);
    const bytes = (size + 1) * 2;
    const window = { after: "", through: null, shared: 0, scanned: 2, sourceBytes: bytes, image: { ...image, bytes } };
    expect(TransferRequest.safeParse({ ...to, kind: "replace", window,
      rows: [["a",escaped,null,null],["b",escaped,null,null]] }).success).toBe(false);
    const references = Array.from({ length: transferLimits.maxRows }, (_,i) => i.toString().padStart(43, "0"));
    expect(TransferReply.safeParse({ ...to, kind: "basis", references }).success).toBe(true);
    references.push("a".repeat(43));
    expect(TransferReply.safeParse({ ...to, kind: "basis", references }).success).toBe(false);
  });

  it("preserves every ordered subset, including empty destination pages and mixed local references", () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.boolean(),fc.boolean(),fc.nat(63)), { maxLength: 96 }),
      (items) => {
        let sourceBytes = 0, bytes = 0;
        const rows: (number | TransferRow)[] = [];
        for (const [i, [include, local, length]] of items.entries()) {
          const key = String(i).padStart(2, "0");
          const size = key.length + 3 * length;
          sourceBytes += size;
          if (include) {
            bytes += size;
            rows.push(local ? i : [key, "猫".repeat(length), null, null]);
          }
        }
        const scanned = items.length;
        const window = { after: "", through: null, limit: 96, scanned, sourceBytes, shared: 0,
          image: { rows: rows.length, bytes, sha256 } };
        const cursor = { after: null, scanned, sourceBytes, shared: 0, rows: rows.length, bytes };
        expect(TransferRequest.safeParse({ ...to, kind: "patch", rows, window }).success).toBe(true);
        expect(TransferCursor.safeParse(cursor).success).toBe(true);
        const impossible = rows.length === scanned ? bytes + 1 : bytes;
        expect(TransferWindow.safeParse({ ...window, sourceBytes: impossible }).success).toBe(false);
        expect(TransferCursor.safeParse({ ...cursor, sourceBytes: impossible }).success).toBe(false);
      }), { seed: 20261227, numRuns: 500 });
  });
});
