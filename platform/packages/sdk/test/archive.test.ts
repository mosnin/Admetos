import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { canonicalJson } from "@admetos/contracts";
import fixtures from "../../../docs/sdk/v1/interop.json";
import { defineApp } from "../src/app.js";
import {
  ArchivedRecord, RecordArchive, portableRecords, ArchiveError, type ArchiveReview, type ArchiveSourceRecord,
} from "../src/archive.js";

const origin = "https://demo.example";
const app = defineApp({
  manifest: {
    manifestVersion: 1, id: "demo", name: "Demo", description: "A record set.",
    homepage: origin, publisher: { name: "Demo", url: origin },
    auth: { redirectUris: [origin + "/cb"], scopes: ["openid", "context:read"] },
    mcp: { url: origin + "/mcp" },
    objects: [{ kind: "task", is: "work", url: origin + "/tasks/{id}" },
      { kind: "note", is: "document", url: origin + "/notes/{id}" }],
  },
  tools: { get: { description: "Read a record.", scopes: ["context:read"], policy: { effect: "read" },
    input: z.strictObject({}), output: z.strictObject({}) } },
});
const note = { kind: "note", schemaVersion: 1, schema: z.strictObject({ text: z.string() }) };
const task = { kind: "task", schemaVersion: 2, schema: z.strictObject({ title: z.string(), cost: z.number().optional() }) };
const defs = [note, task];
const profile = portableRecords(app, defs);
const example = (name: string) => fixtures.contracts.find(c => c.name === name)!.value;
const expected = RecordArchive.parse(example("reviewed record file"));
const { inventory } = expected;
const first = ArchivedRecord.parse(example("current note"));
const tomb = ArchivedRecord.parse(example("deleted note"));
const row = (value: ArchivedRecord) => ({ ...value, orgId: inventory.orgId, schemaVersion: 1 });
const source = [row(first), row(tomb)];
const review: ArchiveReview = { maxRecords: 2, maxBytes: expected.bytes, current: () => true, allow: () => true };
const sink = (chunk: Uint8Array) => chunk.length;
const file = Buffer.from([inventory, first, tomb].map(canonicalJson).join("\n") + "\n");
const hash = (bytes: Uint8Array) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const lenient = { ...review, maxBytes: 1 << 20, maxRecords: 10 };
const run = (rows: ArchiveSourceRecord[]) => profile.export(inventory, rows, sink, lenient);

describe("record export", () => {
  it("encodes exactly the two interoperable positions, including the decomposed string and LF", () => {
    const written: Uint8Array[] = [];
    const seen: string[] = [];
    const got = profile.export(inventory, source, chunk => {
      written.push(chunk);
      return chunk.length;
    }, { ...review, allow(record) {
      expect(Object.isFrozen(record.value) && Object.isFrozen(record)).toBe(true);
      seen.push(record.subject);
      return true;
    } });
    expect(got).toEqual(expected);
    expect(seen).toEqual([first.subject, tomb.subject]);
    expect(Buffer.concat(written)).toEqual(file);
    expect(Object.isFrozen(got.inventory.kinds[0])).toBe(true);
    expect(run([...source].map(({ value, ...rest }) => ({ value, ...rest })))).toEqual(expected);
  });

  it("requires a complete match with the manifest, product schemas and the reviewed counts", () => {
    for (const list of [[], [note], [task, task], [...defs, task], [task, { ...note, schemaVersion: 0 }]]) {
      expect(() => portableRecords(app, list)).toThrow(ArchiveError);
    }
    const [n, t] = inventory.kinds;
    for (const kinds of [[n!], [{ ...n!, is: "message" as const }, t!], [n!, { ...t!, schemaVersion: 7 }],
      [{ ...n!, live: 0, deleted: 2 }, t!], [{ ...n!, live: 2 }, t!]]) {
      expect(() => profile.export({ ...inventory, kinds }, source, sink, lenient)).toThrow(ArchiveError);
    }
    for (const changed of [{ orgId: "elsewhere" }, { schemaVersion: 2 }, { grant: "old" }, { version: 0 },
      { subject: "urn:admetos:elsewhere:note:alpha" }, { value: { text: "x", actor: "unknown" } },
      { value: { text: "\udfff" } }, { value: { text: "x".repeat(262144) } }]) {
      expect(() => run([{ ...row(first), ...changed }, row(tomb)])).toThrow(ArchiveError);
    }
    for (const rows of [[], [row(tomb)], [row(tomb),row(first)], [row(first),row(first)], [...source,row(tomb)]]) {
      expect(() => run(rows)).toThrow(ArchiveError);
    }
  });

  it("permits empty kinds and distinguishes files with the same logical records", () => {
    const header = { ...inventory, kinds: inventory.kinds.map(k => ({ ...k, live: 0, deleted: 0 })) };
    const empty = profile.export(header, [], sink, lenient);
    expect(empty.recordsDigest).toBe(hash(Buffer.alloc(0)));
    expect(profile.verify(empty, [Buffer.from(canonicalJson(header)+"\n")], lenient)).toEqual(empty);
    const other = profile.export({ ...inventory, snapshotId: "another" }, source, sink, lenient);
    expect(other.recordsDigest).toBe(expected.recordsDigest);
    expect(other.digest).not.toBe(expected.digest);
    expect(() => profile.verify(other, [file], lenient)).toThrow(ArchiveError);
    const changed = run([{ ...row(first), value: { text: "a\u0301\n東京" } }, row(tomb)]);
    expect(changed.bytes).toBe(expected.bytes);
    expect(changed.recordsDigest).not.toBe(expected.recordsDigest);
    expect(() => profile.verify(changed, [file], lenient)).toThrow(/digest/);
    expect(() => profile.verify({ ...expected, recordsDigest: changed.recordsDigest }, [file], lenient)).toThrow(/digest/);
  });

  it("enforces the stored row size and refuses lossy and defaulting schemas", () => {
    const size = 262144 - Buffer.byteLength(JSON.stringify({
      schemaVersion: 1, version: first.version, value: { text: "" },
    }));
    const big = (n: number) => [{ ...row(first), value: { text: "x".repeat(n) } }, row(tomb)];
    expect(run(big(size)).bytes).toBeGreaterThan(262144);
    expect(() => run(big(size + 1))).toThrow(ArchiveError);
    const defaults = portableRecords(app, [task, { ...note, schema: z.object({ text: z.string().default("default") }) }]);
    expect(() => defaults.export(inventory, [{ ...row(first), value: {} }, row(tomb)], sink, lenient)).toThrow(ArchiveError);
    const partial = { ...inventory, kinds: inventory.kinds.map(k => k.kind !== "task" ? k : { ...k, live: 1 }) };
    const taskRow = { ...row(first), subject: "urn:admetos:demo:task:a", schemaVersion: 2 };
    const price = (cost: number) => profile.export(partial, [...source, { ...taskRow, value: { title: "buy", cost } }], sink, lenient);
    expect(price(0.001).bytes).toBeGreaterThan(0);
    for (const n of [Number.POSITIVE_INFINITY, NaN, 2**53]) expect(() => price(n)).toThrow(ArchiveError);
  });
});

describe("record file validation", () => {
  it("streams arbitrary breaks inside strings, multibyte values and newlines", () => {
    function* parts(n: number) {
      for (let i = 0; i < file.length; i += n) yield file.subarray(i, i+n);
    }
    for (const n of [1,2,3,4,7,13,31,64,file.length]) expect(profile.verify(expected, parts(n), review)).toEqual(expected);
    for (let i = 1; i < file.length; i++) {
      const halves = [file.subarray(0,i), file.subarray(i)];
      expect(profile.verify(expected, halves, review)).toEqual(expected);
    }
  });

  it("rejects every truncation, including the last LF, and every extra block", () => {
    for (let n = 0; n < file.length; n++) {
      expect(() => profile.verify(expected, [file.subarray(0,n)], review)).toThrow(ArchiveError);
    }
    for (const extra of [Buffer.alloc(0), Buffer.from("\n"), Buffer.from("{}\n"), file]) {
      expect(() => profile.verify(expected, [file, extra], review)).toThrow(ArchiveError);
    }
    expect(() => profile.verify(expected, [], review)).toThrow(ArchiveError);
  });

  it("refuses noncanonical content even if an operator recomputes the file digests", () => {
    const h = canonicalJson(inventory) + "\n", a = canonicalJson(first), b = canonicalJson(tomb);
    function verify(text: string | Buffer) {
      const buf = Buffer.from(text);
      return profile.verify({ inventory, bytes: buf.length, digest: hash(buf),
        recordsDigest: hash(buf.subarray(buf.indexOf(10)+1)) }, [buf], lenient);
    }
    const good = h + a + "\n" + b + "\n";
    const damaged = Buffer.from(good);
    damaged[damaged.indexOf(Buffer.from("東京"))] = 0xff;
    for (const text of [damaged, "\ufeff"+good, good.replaceAll("\n", "\r\n"), good.slice(0,-1), good+"\n",
      good.replace(a, a+" "), good.replace(a, '{"version":9,' + a.slice(1)),
      good.replace(a, JSON.stringify({ ...first, additional: true })), good.replace("東京", "\\ud800"),
      good.replace("東京", "\\u6771\\u4eac"), good.replace('"text":','"__proto__":'),
      h+b+"\n"+a+"\n", h+a+"\n"+a+"\n", h+a+"\n", h+b+"\n", h+"\n", h+"1\n"+b+"\n",
      h+" ".repeat(263000)+"\n", h+"[".repeat(32768)+"0"+"]".repeat(32768)+"\n"]) {
      expect(() => verify(text)).toThrow(ArchiveError);
    }
  });

  it("does not accept an incomplete output or report file data in validation errors", () => {
    const sensitive = "never serialize this";
    for (const write of [() => 0, () => { throw new Error(sensitive); }, async () => 1]) {
      expect(() => profile.export(inventory, source, write as typeof sink, review)).toThrow(/^Record archive output at line 1$/);
    }
    expect(() => run([{ ...row(first), value: { secret: sensitive } }, row(tomb)]))
      .toThrow(/^Record archive record at line 2$/);
  });

  it("checks permission and capacity on either side of file I/O and on every position", () => {
    for (const patch of [{ maxBytes: expected.bytes - 1 }, { maxBytes: NaN }, { maxRecords: 1 }, { maxRecords: -1 },
      { allow() { return false; } }, { allow: (r: ArchivedRecord) => r.value !== null }, { current: () => false },
      { current: () => { throw new Error("supplier failure"); } }, { allow: async () => true }]) {
      const denied = { ...review, ...patch } as ArchiveReview;
      expect(() => profile.verify(expected, [file], denied)).toThrow(ArchiveError);
      expect(() => profile.export(inventory, source, sink, denied)).toThrow(ArchiveError);
    }
    let permitted = true;
    const gate = { ...review, current: () => permitted };
    function* revoke() { yield file; permitted = false; }
    expect(() => profile.verify(expected, revoke(), gate)).toThrow(/decision/);
    permitted = true;
    expect(() => profile.export(inventory, source, bytes => {
      permitted = false;
      return bytes.length;
    }, gate)).toThrow(/decision/);
    const controller = new AbortController();
    const reason = new Error("cancelled");
    expect(() => profile.verify(expected, [file], {
      ...review, signal: controller.signal, allow() { controller.abort(reason); return true; },
    })).toThrow(reason);
  });
});
