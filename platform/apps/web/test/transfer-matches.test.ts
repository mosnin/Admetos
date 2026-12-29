import { describe, expect, it } from "vitest";
import type { FilesTransfer } from "@admetos/contracts";
import { matchTransfers, recoverySummary } from "../src/lib/transfer-matches";

function pending(name: string, patch?: Partial<FilesTransfer>): FilesTransfer {
  return {
    id: "upl_" + name,
    name,
    bytes: 6,
    partBytes: 4,
    received: [2],
    receivedBytes: 2,
    revision: 1,
    expiresAt: "2031-01-21T00:00:00Z",
    destination: "Location",
    busy: false,
    review: { audience: "account", access: [], proof: "a".repeat(64) },
    ...patch,
  };
}
function local(name: string, value = "abcdef", path = "City") {
  return Object.defineProperty(new File([value], name), "webkitRelativePath", { value: path + "/" + name });
}
describe("matching original files after a restart", () => {
  it("matches by exact name and size, showing local paths only for files that can be resumed", () => {
    const plan = matchTransfers(
      [pending("Cover"), pending("Still"), pending("Receipt")],
      [local("cover"), local("Cover", "12345"), local("  Still  "), local("Receipt"), local("Other")],
    );
    expect(plan.ignored).toBe(3);
    expect(plan.rows.map((r) => r.file?.webkitRelativePath)).toEqual([undefined, "City/  Still  ", "City/Receipt"]);
    expect(recoverySummary(plan.rows.filter((r) => r.file))).toEqual({ remaining: 8, received: 4, total: 12 });
  });
  it("never assigns a duplicate even if just one reservation is writable", () => {
    const p = pending("Draft");
    const localFile = local("Draft");
    const a = matchTransfers([p], [localFile, local("Draft", "abcdea", "Other")]);
    expect(a.rows[0]?.skip).toMatch(/Multiple/);
    expect(a.rows[0]?.file).toBeUndefined();
    const b = matchTransfers([p, pending("Draft", { id: "other", busy: true })], [localFile]);
    expect(b.rows.every((row) => !row.file)).toBe(true);
    expect(b.rows[0]?.skip).toMatch(/Multiple/);
    expect(b.rows[1]?.skip).toMatch(/uploading/);
  });
  it("leaves unavailable and unreviewed destinations for manual resolution", () => {
    const rows = [
      pending("One", { destination: null }),
      pending("Two", { review: undefined }),
      pending("Three", { busy: true }),
      pending("Four", { received: [], receivedBytes: 0 }),
      pending("Five", { received: [1, 2], receivedBytes: 6 }),
    ];
    const result = matchTransfers(
      rows,
      rows.map((t) => local(t.name)),
    );
    expect(result.rows.map((r) => r.file?.name)).toEqual([undefined, undefined, undefined, "Four", "Five"]);
    expect(recoverySummary(result.rows.slice(3))).toEqual({ remaining: 6, received: 6, total: 12 });
  });
});
