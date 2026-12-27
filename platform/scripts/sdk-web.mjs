// Installed-product geometry and SQL work per verified sign-in. Test identities only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const local = name => {
  const path = require.resolve(name);
  assert(path.startsWith(project + sep), "Use a self-contained installation");
  return import(pathToFileURL(path).href);
};
const { webFixture } = await local("@admetos/conformance");
const { sqliteStore } = await local("@admetos/sdk/storage");
const { webSessions, webSessionHome } = await local("@admetos/sdk/web");
const { notes } = await local("./dist/contract.js");
const { registry } = await local("./dist/server.js");
const { SDK_VERSION } = await local("@admetos/sdk/app");
const registration = { appId: "demo", issuer: "https://accounts.admetos.invalid", clientId: "fixture.demo" };
const depths = [0, 3, 12];
const counts = new Uint32Array(1 << 24);

function census(n, pattern) {
  const groups = depths.map(bits => new Uint32Array(1 << bits));
  counts.fill(0);
  const bytes = Buffer.alloc(4 * n);
  let peak = 0, occupied = 0, pairs = 0;
  for (let i = 0; i < n; i++) {
    const subject = pattern === "people" ? "usr_synthetic" + i : "usr_test0001";
    const sessionId = "session-test-" + (pattern === "one-session" ? 0 : i);
    const home = webSessionHome({ ...registration, subject, sessionId });
    const x = Number.parseInt(home.slice(3), 16);
    bytes.writeUInt32LE(x, 4 * i);
    if (!counts[x]) occupied++;
    pairs += counts[x];
    peak = Math.max(peak, ++counts[x]);
    for (let d = 0; d < depths.length; d++) groups[d][x >>> (24 - depths[d])]++;
  }
  const cells = groups.map((a, i) => {
    a.sort();
    assert.equal(a.reduce((x, y) => x + y), n);
    return { depth: depths[i], occupied: a.filter(Boolean).length, min: a[0], p99: a[Math.ceil(a.length * .99) - 1], peak: a.at(-1) };
  });
  return { n, pattern, occupied, pairs, peak, cells, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function replay(size, depth) {
  const origin = new URL(notes.manifest.homepage).origin;
  const fixture = await webFixture(notes.manifest);
  const { org, subject, sessionId } = fixture.person;
  const { issuer, clientId } = fixture.options;
  const home = webSessionHome({ appId: notes.manifest.id, issuer, clientId, subject, sessionId });
  const dir = mkdtempSync(join(tmpdir(), "admetos-web-"));
  const files = new Map();
  let tally;
  function open(name) {
    const db = new DatabaseSync(join(dir, name + ".db"));
    const store = sqliteStore({
      prepare(statement) {
        const q = db.prepare(statement);
        return {
          all(...values) {
            if (tally) tally[statement.includes("WHERE k =") ? "lookups" : "otherReads"]++;
            return q.all(...values);
          },
          run(...values) {
            if (tally) tally.writes++;
            return q.run(...values);
          },
        };
      },
      exec(sql) {
        if (tally && sql === "BEGIN IMMEDIATE") tally.transactions++;
        return db.exec(sql);
      },
    });
    return { db, store };
  }
  function restart() {
    for (const { db } of files.values()) db.close();
    files.clear();
    for (let i = 0; i < 1 << depth; i++) files.set(i, open(String(i)));
  }
  function route(address) {
    if (tally) tally.selections++;
    return files.get(Number.parseInt(address.slice(3), 16) >>> (24 - depth)).store;
  }
  function product() {
    return webSessions({ ...fixture.options, current: registry.authorize, store: route, returnTo: origin + "/" });
  }
  const measure = async action => {
    tally = { selections: 0, transactions: 0, lookups: 0, otherReads: 0, writes: 0 };
    try { await action(); return tally; }
    finally { tally = undefined; }
  };
  try {
    restart();
    route(home).transaction(tx => {
      registry.install(tx, { orgId: org.id, accountsId: "ins_00000001", scopes: ["context:read"], expectedRevision: 0 });
      assert(registry.enroll(tx, { orgId: org.id, userId: subject, role: org.role }));
    });
    const cookies = [];
    let app = product();
    for (let i = 0; i < size; i++) {
      const first = await app.begin(new Request(origin + "/sign-in", { method: "POST", headers: { origin } }));
      const callback = fixture.authorize(first.headers.get("location"));
      const pending = first.headers.getSetCookie()[0].split(";")[0];
      const res = await app.finish(new Request(callback, { headers: { cookie: pending } }));
      const line = res.headers.getSetCookie().find(item => item.startsWith("__Host-admetos-" + notes.manifest.id + "-session="));
      assert(line.includes("=adm_web1_" + home.slice(3) + "_"));
      cookies.push(line.split(";")[0]);
    }
    assert.equal(new Set(cookies).size, size);
    const session = (cookie = cookies[0]) => app.read(new Request(origin, { headers: { cookie } }));
    for (const cookie of cookies) assert(await session(cookie));
    const read = await measure(async () => assert(await session()));
    const delivery = await fixture.logout();
    const first = await measure(async () => assert.equal((await app.backchannel(delivery.clone())).status, 200));
    // A lost reply and process restart do not remove the exact recorded end.
    restart();
    app = product();
    const again = await measure(async () => assert.equal((await app.backchannel(delivery)).status, 200));
    const closed = await measure(async () => assert.equal(await session(), null));
    let blocked = 0;
    for (const cookie of cookies) if (await session(cookie) === null) blocked++;
    assert.equal(blocked, size);
    const pages = [];
    const real = Date.now;
    try {
      // This disposable process owns the clock. Advance beyond every scheduled row.
      Date.now = () => real() + 940_000;
      const target = route(home);
      while (target.transaction(app.nextExpiry) !== undefined) {
        const n = app.clearExpired(target, 8);
        assert(n > 0 && n <= 8);
        pages.push(n);
      }
    } finally { Date.now = real; }
    assert.equal(pages.reduce((a, b) => a + b), size + 1);
    return { size, depth, blocked, read, first, again, closed, pages };
  } finally {
    for (const { db } of files.values()) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const signed = [], population = [];
for (const depth of [0, 3]) for (const size of [1, 8, 128]) signed.push(await replay(size, depth));
const vectors = [["usr_test0001", "session-test-12"], ["usr_test0001", "session-test-2568"],
  ["é", "東京"], ["e\u0301", "ab🎋cd"], ["a\\b", "x\"y"]].map(([subject, sessionId]) =>
  [subject, sessionId, webSessionHome({ ...registration, subject, sessionId })]);
for (const n of [5, 1_000_000]) for (const pattern of ["people", "sessions", "one-session"]) {
  population.push(census(n, pattern));
}
console.log(JSON.stringify({ webExperiment: 1, sdk: SDK_VERSION, node: process.version,
  sqlite: process.versions.sqlite, registration, vectors, signed, population }, null, 2));
