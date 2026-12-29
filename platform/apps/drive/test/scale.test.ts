// Run FILES_TEST_SCALE=1 pnpm --filter @admetos/drive test test/scale.test.ts --reporter=verbose --silent=false
// This measures the actual listing, search, rights and lifecycle code against
// SQLite. It deliberately excludes R2 transfer, D1 network and Worker latency.
import { it, expect } from "vitest";
import type { RecoveryPreview, RecoveryProgress } from "@admetos/contracts";
import {
  applyAccountsEvent,
  createFolder,
  share,
  unshare,
  getFile,
  getFolder,
  visiblePage,
  visibleItem,
  roomAccessPage,
  writeFile,
  trash,
  purge,
  usage,
} from "../src/drive.js";
import { library, directory } from "../src/library.js";
import { command } from "../src/commands.js";
import { ADA, BOB, ORG, CAROL, person, world, text } from "./harness.js";
const scale = (globalThis as { process?: { env?: Record<string, string> } }).process?.env?.FILES_TEST_SCALE === "1";
const workspace = { kind: "workspace" as const },
  mine = { kind: "private" as const, userId: ADA };
const teamId = "tem_0123456789abcdefghijklmnop",
  team = { kind: "team" as const, teamId };
const owner = person(ADA, "owner"),
  personB = person(BOB),
  other = person(CAROL);
const browse = { sort: "name" as const, ascending: true };
const clock = () => performance.now();

it("keeps complete counts, inherited access and recovery correct with a mixed library", async () => {
  const count = scale ? 100000 : 2000;
  const { drive: d, raw, clock: time } = world();
  const results: { operation: string; p50: number; p95: number; statements: number }[] = [];
  let queries = 0;
  const db = d.db;
  d.db = {
    prepare(sql: string) {
      queries++;
      return db.prepare(sql);
    },
    batch: db.batch.bind(db),
  } as D1Database;
  const runs = scale ? 20 : 1;
  async function measure<T>(operation: string, operationCall: (i: number) => Promise<T>) {
    const totals: number[] = [];
    let statements = 0;
    let last: T;
    for (let i = 0; i < runs; i++) {
      queries = 0;
      const start = clock();
      last = await operationCall(i);
      totals.push(clock() - start);
      statements = Math.max(statements, queries);
    }
    totals.sort((a, b) => a - b);
    const nth = (q: number) => Math.round(totals[Math.ceil(q * totals.length) - 1]! * 100) / 100;
    results.push({ operation, p50: nth(0.5), p95: nth(0.95), statements });
    return last!;
  }
  await applyAccountsEvent(d, {
    id: "evt_teams1",
    source: "adm://accounts",
    type: "com.admetos.accounts.member.teams_changed",
    orgid: ORG,
    data: { org: ORG, userId: BOB, role: "member", by: ADA, teams: [teamId], membershipVersion: 1 },
  });
  const add = (name: string, space: typeof workspace | typeof team | typeof mine, parentId: string | null = null) =>
    createFolder(d, owner, { name, space, parentId });
  const main = await add("Projects", workspace);
  const studio = await add("Team", team);
  const top = await add("Invoices", mine);
  const sub = await add("December", mine, top.id);
  const secret = await add("Hidden", mine);
  const grant = () => share(d, owner, top.id, { grantee: { kind: "person" as const, userId: BOB }, role: "viewer" });
  const first = await grant();
  await usage(d, owner);
  const start = clock();
  // No application input enters this test fixture. Generate real metadata,
  // FTS and version rows, let the production object accounting triggers fire.
  raw.exec(`BEGIN;
    WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<${count}),
      bucket(i,segment) AS (SELECT i,i%20 FROM series)
    INSERT INTO file(id,org_id,space_kind,space_ref,folder_id,name,version,version_id,media_type,bytes,sha256,scan,created_by_type,created_by,created_at,updated_at,indexed_version)
    SELECT 'fil_'||printf('%024d',i),'${ORG}',
      CASE WHEN segment<12 THEN 'workspace' WHEN segment<15 THEN 'team' ELSE 'private' END,
      CASE WHEN segment<12 THEN '' WHEN segment<15 THEN '${teamId}' ELSE '${ADA}' END,
      CASE WHEN segment<12 THEN '${main.id}' WHEN segment<15 THEN '${studio.id}' WHEN segment=15 THEN '${sub.id}' ELSE '${secret.id}' END,
      CASE WHEN segment>=16 THEN 'Hidden ' ELSE 'Record ' END||printf('%07d',i)||'.txt',1,'ver_'||printf('%024d',i),
      'text/plain',i%700+1,printf('%064x',i),'clean','user','${ADA}',${time.t - count}+i,${time.t - count}+i,'ver_'||printf('%024d',i)
    FROM bucket;
    INSERT INTO file_version(id,file_id,org_id,version,object_key,bytes,counted,sha256,media_type,scan,created_by_type,created_by,created_at)
    SELECT version_id,id,org_id,version,'objects/'||id,bytes,1,sha256,media_type,scan,created_by_type,created_by,created_at FROM file;
    UPDATE org_usage SET used_bytes=(SELECT sum(bytes) FROM file) WHERE org_id='${ORG}';
    INSERT INTO file_text(name,body,file_id,org_id) SELECT name,CASE WHEN rowid%101=0 THEN 'Rendezvous location' ELSE 'Meeting in studio' END,id,org_id FROM file;
    INSERT INTO files_search_locator(doc,file_id) SELECT rowid,file_id FROM file_text;
    INSERT INTO share(id,org_id,target_kind,target_id,grantee_kind,grantee_id,role,created_by_type,created_by,created_at)
      SELECT 'shr_'||substr(id,5),org_id,'file',id,'person','${BOB}','commenter','user','${ADA}',created_at FROM file WHERE rowid%200=19;
    COMMIT;`);
  const seeded = Math.round(clock() - start);
  const dbBytes = Number(raw.prepare("PRAGMA page_count").get()?.page_count) * Number(raw.prepare("PRAGMA page_size").get()?.page_size);
  const list = (folderId: string, space: typeof workspace | typeof mine | typeof team, cursor?: string) =>
    directory(d, personB, { folderId, space, browse, ...(cursor ? { cursor } : {}) });
  const dir = await measure("Open workspace folder", () => list(main.id, workspace));
  expect(dir.total).toBe(count * 0.6);
  expect(dir.files).toHaveLength(100);
  const next = await measure("Continue sorted page", () => list(main.id, workspace, dir.cursor));
  expect(next.files).toHaveLength(100);
  expect(new Set([...dir.files, ...next.files].map((f) => f.id)).size).toBe(200);
  const teamList = await measure("Open team folder", () => list(studio.id, team));
  expect(teamList.total).toBe(count * 0.15);
  const inherited = await measure("Open inherited folder", () => list(sub.id, mine));
  expect(inherited.total).toBe(count * 0.05);
  expect(inherited.readOnly).toHaveLength(100);
  const roomFiles = Array.from({length:200}, (_,n) => "fil_"+String(n+1).padStart(24,"0"));
  const rooms = await measure("Check 200 discussion rooms", () => roomAccessPage(d, personB, roomFiles));
  // 160 via the workspace, team and inherited paths, plus row 19's
  // explicit commenter grant within the private tree.
  expect(rooms).toHaveLength(161);
  expect(queries).toBeLessThanOrEqual(2);
  expect(rooms.filter(r=>Number(r.id.slice(4))%20>=16)).toEqual([{id: roomFiles[18], role: "commenter", trashed: false}]);
  const search = await measure("Ranked content search", () =>
    library(d, personB, { view: "search", query: "rendezvous", browse: { ...browse, sort: "default" } }),
  );
  const oracle = raw.prepare("SELECT count(*) n FROM file WHERE rowid%101=0 AND (rowid%20<16 OR rowid%200=19)").get();
  expect(search.total).toBe(oracle?.n);
  const matches = await measure("Search frequent name", () => library(d, personB, { view: "search", query: "Record", browse }));
  expect(matches.total).toBe(count * 0.8);
  const picking = {...personB,filesSession:"scale-session"};
  const all = await measure("Plan all search matches", () => library(d,picking,{view:"search",query:"Record",browse,selection:{op:"start"}}));
  expect(all.selection?.total).toBe(matches.total);
  const id = all.selection!.id;
  const lastPage = all.selection!.pages - 1;
  const end = await measure("Verify final planned page", () => directory(d,picking,{space:workspace,selection:{op:"page",id,page:lastPage}}));
  expect(end.files).toHaveLength(100);
  expect(end.files.every(f=>!matches.files.some(m=>m.id===f.id))).toBe(true);
  const confirmed=await directory(d,picking,{space:workspace,selection:{op:"confirm",id,exclude:[end.files[0]!.id],count:all.selection!.total-1}});
  expect(confirmed.selection?.excluded).toBe(1);
  const bound = await directory(d,picking,{space:workspace,selection:{op:"page",id,page:lastPage}});
  expect(bound.files).toHaveLength(99);
  const firstRanked = await library(d, personB, { view: "search", query: "Record", browse: { ...browse, sort: "default" } });
  expect(firstRanked.cursor).toBeTruthy();
  const secondRanked = await library(d, personB, {
    view: "search",
    query: "Record",
    browse: { ...browse, sort: "default" },
    cursor: firstRanked.cursor!,
  });
  expect(secondRanked.total).toBe(matches.total);
  expect(new Set([...firstRanked.files, ...secondRanked.files].map((f) => f.id)).size).toBe(200);
  expect((await library(d, other, { view: "search", query: "Hidden", browse })).total).toBe(0);
  const shared = await measure("Shared with me", () => library(d, personB, { view: "shared", browse }));
  expect(shared.total).toBe(count / 200 + 1);
  expect(shared.commentOnly?.length).toBe(Math.min(99, count / 200));
  const storage = await measure("Sort storage", () => library(d, personB, { view: "storage", browse: { sort: "size", ascending: false } }));
  expect(storage.total).toBe(count * 0.8 + count / 200);
  await unshare(d, owner, first.shareId);
  const child = inherited.files[0]!;
  await measure("Grant, check, revoke, recheck", async () => {
    const r = await grant();
    expect(await visibleItem(d, personB, child.id)).toBeTruthy();
    await unshare(d, owner, r.shareId);
    expect(await visibleItem(d, personB, child.id)).toBeNull();
  });
  expect((await library(d, personB, { view: "search", query: "Record", browse })).total).toBe(count * 0.75);
  const startBytes = (await usage(d, owner)).bytes;
  const plans = await Promise.all(
    Array.from({ length: runs }, (_, i) => writeFile(d, owner, { name: "Journal " + i + ".txt", bytes: text("Entry " + i) })),
  );
  time.t += 1000;
  const at = new Date(time.t).toISOString();
  time.t += 1000;
  for (const p of plans) await writeFile(d, owner, { name: p.name, bytes: text("Edit " + p.name), replaceFileId: p.id });
  await measure("Restore an older version", async (i) => {
    const r = (await command(d, owner, { op: "previewRecovery", at, files: [plans[i]!.id] })) as RecoveryPreview;
    const restored = (await command(d, owner, { op: "runRecovery", plan: r.plan!, files: [plans[i]!.id] })) as RecoveryProgress;
    expect(restored.applied).toBe(1);
  });
  await measure("Trash and purge with history", async (i) => {
    const p = plans[i]!;
    await trash(d, owner, p.id);
    await purge(d, owner, p.id);
  });
  expect((await usage(d, owner)).bytes).toBe(startBytes);
  if (scale) console.log("FILES_SCALE " + JSON.stringify({ count, runs, seeded, dbBytes, results }));
}, 240000);

it("gives a page and a direct open the same effective role across expiry, departure and archiving", async () => {
  const { drive: d, raw, clock: time } = world();
  await applyAccountsEvent(d, {
    id: "evt_teams2",
    source: "adm://accounts",
    type: "com.admetos.accounts.member.teams_changed",
    orgid: ORG,
    data: { org: ORG, userId: BOB, role: "member", by: ADA, teams: [teamId], membershipVersion: 1 },
  });
  const parent = await createFolder(d, owner, { space: mine, name: "Shared", parentId: null });
  const child = await createFolder(d, owner, { space: mine, name: "Documents", parentId: parent.id });
  const file = await writeFile(d, owner, { name: "Document.txt", folderId: child.id, bytes: text("document") });
  const extra = await writeFile(d, owner, { name: "Unshared.txt", space: mine, bytes: text("secret") });
  const internal = await writeFile(d, owner, { name: "Team.txt", space: team, bytes: text("team") });
  const workspaceFile = await writeFile(d, owner, { name: "Workspace.txt", space: workspace, bytes: text("workspace") });
  const targets = [parent.id, child.id, file.id, extra.id, internal.id, workspaceFile.id];
  const parity = async () => {
    for (const who of [personB, owner, other, person(CAROL, "admin")]) {
      const levels = new Map<string, number>();
      const page = await visiblePage(d, who, targets, false, levels);
      for (const id of targets) {
        expect(page.get(id) ?? null).toEqual(await visibleItem(d, who, id));
        if (page.has(id)) expect(levels.get(id)).toBe((await (id.startsWith("fil_") ? getFile(d, who, id) : getFolder(d, who, id))).level);
        else expect(levels.has(id)).toBe(false);
      }
    }
  };
  await share(d, owner, parent.id, { grantee: { kind: "team", teamId }, role: "commenter" });
  await share(d, owner, child.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
  await share(d, owner, file.id, {
    grantee: { kind: "person", userId: BOB },
    role: "editor",
    expiresAt: new Date(time.t + 3600000).toISOString(),
  });
  await share(d, owner, internal.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
  await parity();
  time.t += 3600001;
  await parity();
  raw.prepare("UPDATE team_member SET library_role='viewer' WHERE org_id=? AND user_id=?").run(ORG, BOB);
  await parity();
  raw.prepare("UPDATE team SET deleted_at=? WHERE org_id=?").run(time.t, ORG);
  await parity();
  raw.prepare("INSERT INTO departed(org_id,user_id,at) VALUES(?,?,?)").run(ORG, ADA, time.t);
  await parity();
});

it("replaces and removes text correctly when a rolling upgrade has a missing or reused locator", async () => {
  const { raw, drive: d } = world();
  const a = "fil_AAAAAAAAAAAAAAAAAAAAAAAA",
    b = "fil_BBBBBBBBBBBBBBBBBBBBBBBB";
  await d.text.put(ORG, a, "A.txt", "Coriander");
  const old = raw.prepare("SELECT doc FROM files_search_locator WHERE file_id=?").get(a)!.doc as number;
  // An older Worker is unaware of the locator and reuses its document key.
  raw.prepare("DELETE FROM file_text WHERE rowid=?").run(old);
  raw.prepare("INSERT INTO file_text(rowid,name,body,file_id,org_id) VALUES(?,'B.txt','Tarragon',?,?)").run(old, b, ORG);
  raw.prepare("INSERT INTO file_text(name,body,file_id,org_id) VALUES('A.txt','Rosemary',?,?)").run(a, ORG);
  await d.text.put(ORG, a, "Updated.txt", "Cilantro");
  expect(await d.text.query(ORG, "Rosemary", 20)).toEqual([]);
  expect(await d.text.query(ORG, "Cilantro", 20)).toEqual([a]);
  expect(await d.text.query(ORG, "Tarragon", 20)).toEqual([b]);
  await d.text.remove([a]);
  expect(await d.text.query(ORG, "Tarragon", 20)).toEqual([b]);
  await d.text.remove([b]);
  expect(raw.prepare("SELECT count(*) n FROM file_text").get()?.n).toBe(0);
  expect(raw.prepare("SELECT count(*) n FROM files_search_locator").get()?.n).toBe(0);
});
