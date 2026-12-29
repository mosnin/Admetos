import { it, expect, vi } from "vitest";
import type { TrashReview, TrashProgress } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { drainDeletions, writeFile, trash, usage, createFolder } from "../src/drive.js";
import { world, text, person, ADA, BOB, ORG, OTHER_ORG } from "./harness.js";
import type { Person } from "../src/guest.js";

const scale = (globalThis as { process?: { env?: Record<string, string> } }).process?.env?.FILES_TEST_TRASH_SCALE === "1";
const owner = { ...person(ADA, "owner"), filesSession: "queue-session" } as Person;

it("debits a set once, assigns surviving bytes, preserves events per actor, and rolls back a competing sweep", async () => {
  const { drive: d, raw, audit, usageRow, blobs, clock, outbox } = world();
  const other = person(BOB, "owner", OTHER_ORG);
  const file = (name: string, data: string, p = owner) => writeFile(d, p, { name, bytes: text(data) });
  const a = await file("First", "original");
  const b = await file("Duplicate", "original");
  const c = await file("Third", "retained");
  const e = await file("Other", "other", other as Person);
  const live = await writeFile(d, owner, { name: "Private", bytes: text("retained"), space: { kind: "private", userId: ADA } });
  const another = await file("Live", "X", other as Person);
  await writeFile(d, owner, { name: "Revision", replaceFileId: a.id, bytes: text("revision") });
  const oldBytes = usageRow()!.used_bytes,
    otherBytes = usageRow(OTHER_ORG)!.used_bytes;
  clock.t += 86400000;
  for (const item of [a, b, c, e]) {
    const actor = item.id === e.id ? other : owner;
    await trash(d, actor, item.id);
    raw
      .prepare("INSERT INTO file_deletion(target_id,batch_id,org_id,user_id,requested_at) VALUES(?,?,?,?,?)")
      .run(item.id, "del_test" + item.orgId, item.orgId, actor === owner ? ADA : BOB, clock.t);
  }
  const remove = vi.spyOn(blobs, "delete");
  const removed = await Promise.all([drainDeletions(d), drainDeletions(d)]);
  expect(removed[0]! + removed[1]!).toBe(4);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(usageRow()!.used_bytes).toBe(8);
  expect(usageRow(OTHER_ORG)!.used_bytes).toBe(1);
  expect(
    raw.prepare("SELECT org_id,peak_bytes FROM storage_day WHERE day=? ORDER BY org_id").all(new Date(clock.t).toISOString().slice(0, 10)),
  ).toEqual([
    { org_id: ORG, peak_bytes: oldBytes },
    { org_id: OTHER_ORG, peak_bytes: otherBytes },
  ]);
  const remaining = raw.prepare("SELECT file_id,counted FROM file_version ORDER BY org_id").all();
  expect(remaining).toEqual([
    { file_id: live.id, counted: 1 },
    { file_id: another.id, counted: 1 },
  ]);
  expect(raw.prepare("SELECT used,attributed FROM files_space_usage WHERE org_id=? AND area='private'").get(ORG)).toMatchObject({
    used: 8,
    attributed: 8,
  });
  expect(raw.prepare("SELECT count(*) n FROM file_cleanup").get()?.n).toBe(0);
  expect(blobs.objects.size).toBe(2);
  const log = audit().filter((x) => x.action === "file.deleted");
  expect(log).toHaveLength(4);
  expect(log.find((x) => x.target === e.id)).toMatchObject({ actor_id: BOB });
  const events = outbox().filter((x) => x.type.endsWith("file.deleted"));
  expect(events).toHaveLength(4);
  expect(events.find((x) => x.org_id === OTHER_ORG)?.data).toMatchObject({ by: { type: "user", id: BOB }, fileId: e.id, reason: "purged" });
});

it(
  "reviews and reclaims an entire Trash independently of browser page size",
  async () => {
    const { drive: d, raw, clock, usageRow, blobs } = world();
    const count = scale ? 100000 : 267;
    const top = await createFolder(d, owner, { parentId: null, name: "Older records" });
    await usage(d, owner);
    const start = performance.now();
    // Every fourth item belongs to the same trashed folder. The other
    // records are independent roots. Objects are simulated, D1 uses SQLite.
    raw.exec(`BEGIN;
  UPDATE folder SET trashed_at=${clock.t} WHERE id='${top.id}';
  WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<${count})
   INSERT INTO file(id,org_id,space_kind,space_ref,folder_id,name,version,version_id,media_type,bytes,sha256,scan,created_by_type,created_by,created_at,updated_at,trashed_at,trashed_via)
   SELECT 'fil_'||printf('%024d',i),'${ORG}','workspace','',CASE WHEN i%4=0 THEN '${top.id}' END, 'Archive '||i,1,'ver_'||printf('%024d',i),
   'text/plain',1,printf('%064x',i),'clean','user','${ADA}',${clock.t},${clock.t},${clock.t},CASE WHEN i%4=0 THEN '${top.id}' END FROM series;
  INSERT INTO file_version(id,file_id,org_id,version,object_key,bytes,counted,sha256,media_type,scan,created_by_type,created_by,created_at)
   SELECT version_id,id,org_id,version,'objects/'||id,bytes,1,sha256,media_type,scan,created_by_type,created_by,created_at FROM file;
  UPDATE org_usage SET used_bytes=${count} WHERE org_id='${ORG}';
  COMMIT;`);
    const seeded = performance.now();
    const r = (await command(d, owner, { op: "trashReview", space: "workspace" })) as TrashReview;
    const reviewed = performance.now();
    expect(r).toMatchObject({ roots: count - Math.floor(count / 4) + 1, files: count, folders: 1, versions: count, bytes: count });
    const remove = vi.spyOn(blobs, "delete");
    const result = (await command(d, owner, {
      op: "trashConfirm",
      id: r.id,
      space: r.space,
      permanent: true,
      items: count + 1,
    })) as TrashProgress;
    const confirmed = performance.now();
    expect(result.remaining).toBe(count + 1 - 12);
    let left = result.remaining;
    const times: number[] = [];
    while (left) {
      const before = performance.now();
      const removed = await drainDeletions(d, r.id, true);
      times.push(performance.now() - before);
      expect(removed).toBeGreaterThan(0);
      left = Number(raw.prepare("SELECT count(*) n FROM file_deletion WHERE batch_id=?").get(r.id)?.n);
      if (scale && times.length % 100 === 0) console.log("remaining", left, Math.round(times.at(-1)!));
    }
    expect(remove.mock.calls.length).toBe(1 + Math.ceil((count - 12) / 128));
    expect(usageRow()!.used_bytes).toBe(0);
    expect(raw.prepare("SELECT count(*) n FROM file_cleanup").get()?.n).toBe(0);
    expect(raw.prepare("SELECT count(*) n FROM audit_log WHERE action='file.deleted'").get()?.n).toBe(count);
    expect(raw.prepare("SELECT count(*) n FROM outbox WHERE type LIKE '%.file.deleted'").get()?.n).toBe(count);
    expect(raw.prepare("SELECT count(*) n FROM folder").get()?.n).toBe(0);
    times.sort((a, b) => a - b);
    if (scale)
      console.log(
        "FILES_TRASH_SCALE",
        JSON.stringify({
          count,
          seed: Math.round(seeded - start),
          review: Math.round(reviewed - seeded),
          confirm: Math.round(confirmed - reviewed),
          drain: Math.round(performance.now() - confirmed),
          median: Math.round(times[Math.floor(times.length * 0.5)]!),
          p95: Math.round(times[Math.floor(times.length * 0.95)]!),
          groups: remove.mock.calls.length,
        }),
      );
  },
  scale ? 900000 : 30000,
);
