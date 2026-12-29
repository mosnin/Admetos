// Native client requests deliberately omit browser cookies and Fetch Metadata.
// The isolated fixture mints every credential used below on loopback only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { as, origin, upload } from "./local-client.mjs";

const personal = as("personal"),
  owner = as("owner"),
  member = as("member");
const actor = { person: "usr_robin", workspace: "org_personal" };
const team = { ...actor, workspace: "org_studio" },
  lena = { ...team, person: "usr_lena" };
const tag = randomUUID().slice(0, 8);
const folder = (name, parent) => personal.post("/folders", { name, parent });
const root = (await folder("Studio " + tag)).id;
const sub = (await folder("Blue & Gold", root)).id;
const add = (name, data = "Works", folder = root) => upload(name, Buffer.from(data), { folder }, personal);
const name = "Rêve & 100% #1.txt",
  bytes = Buffer.from("Summer evening 🌙");
const file = await add(name, bytes);
const path = encodeURIComponent(name);
for (const exclude of [".env", "device.pem", "package.cmd", "desktop.ini", "NUL.txt"]) await add(exclude);
const a = await add("Twins.txt", "First"),
  b = await add("twins.TXT", "Second");
await add("steps.md", "# One\n## Two", sub);
const size = 8 * 1024 ** 2;
const big = Buffer.alloc(size + 311, 0x42);
big.write("a line through the middle", size - 12);
await add("sample.bin", big, sub);
const connect = { op: "connect", actor, root, hours: 1, label: "Home computer", confirmed: true };
await personal.request("/desktop", { ...connect, confirmed: false }, 400);
await personal.request("/desktop", { ...connect, actor: team }, 403);
await personal.request("/desktop", connect, 403, { origin: "https://unrelated.example.test" });
await as("guest").request("/desktop", undefined, 401);

export function native(setup, method, path = "", headers = {}, body = "", auth = true) {
  assert.equal(new URL(setup.url).origin, origin);
  return new Promise((resolve, reject) => {
    const req = request(
      setup.url + path,
      {
        method,
        headers: { ...headers, ...(body ? { "content-length": Buffer.byteLength(body) } : {}) },
        ...(auth ? { auth: setup.username + ":" + setup.password } : {}),
      },
      (res) => {
        const chunks = [];
        res.on("error", reject);
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, h: res.headers, bytes: Buffer.concat(chunks), text: () => Buffer.concat(chunks).toString() }),
        );
      },
    );
    req.on("error", reject);
    req.setTimeout(30000, () => req.destroy(new Error("Connection timed out")));
    req.end(body);
  });
}

function useClient(setup) {
  const binary = process.env.FILES_RCLONE;
  if (!binary) return;
  // No password on the command line, disk, assertion messages or log.
  const obscured = spawnSync(binary, ["obscure", "-"], { input: setup.password, encoding: "utf8" });
  assert.ok(obscured.status === 0 && obscured.stdout.trim());
  const env = {
    PATH: process.env.PATH,
    RCLONE_CONFIG: "/dev/null",
    RCLONE_CONFIG_LOCALFILES_TYPE: "webdav",
    RCLONE_CONFIG_LOCALFILES_VENDOR: "other",
    RCLONE_CONFIG_LOCALFILES_USER: setup.username,
    RCLONE_CONFIG_LOCALFILES_PASS: obscured.stdout.trim(),
    RCLONE_CONFIG_LOCALFILES_URL: setup.url,
    NO_PROXY: "127.0.0.1",
  };
  const run = (cmd, path) => {
    const result = spawnSync(
      binary,
      [cmd, "localfiles:" + path, "--retries", "1", "--low-level-retries", "1", ...(cmd === "lsf" ? ["-R"] : [])],
      { env, timeout: 45000, maxBuffer: 12 * 1024 ** 2 },
    );
    assert.equal(result.status, 0, "rclone " + cmd + " did not complete");
    return result.stdout;
  };
  const tree = run("lsf", "").toString().trim().split("\n");
  for (const key of ["Blue & Gold/", "Blue & Gold/steps.md", "Blue & Gold/sample.bin", name]) assert.ok(tree.includes(key), key);
  assert.equal(tree.length, 6);
  assert.ok(run("cat", "Blue & Gold/sample.bin").equals(big));
  assert.ok(run("cat", name).equals(bytes));
  console.log("Independent rclone WebDAV client listed six entries and verified both downloads");
}

const { setup: x } = await personal.post("/desktop", connect);
const disconnect = { op: "disconnect", actor, id: x.id };
const read = (...args) => native(x, ...args);
const list = (headers = {}, body = "", path = "") => read("PROPFIND", path, { Depth: "1", ...headers }, body);
try {
  assert.ok(x.url.startsWith(origin + "/api/files-desktop/") && x.password.length === 43);
  const current = await personal.get("/desktop");
  const c = current.connections.find((r) => r.id === x.id);
  assert.ok(c.current && !("setup" in current) && !JSON.stringify(current).includes(x.password));
  const second = await (await personal.request("/desktop", undefined, 200, { "x-fixture-session": "second" })).json();
  assert.equal(second.connections.find((r) => r.id === x.id).current, false);
  assert.ok(!(await owner.get("/desktop")).connections.some((r) => r.id === x.id));
  assert.equal((await read("OPTIONS", "", {}, "", false)).h.dav, "1");
  for (const method of ["PUT", "POST", "DELETE", "MKCOL", "PROPPATCH", "COPY", "MOVE", "LOCK"])
    assert.equal((await read(method, path)).status, 405, method);
  assert.equal((await read("GET", path, {}, "", false)).status, 401);
  assert.equal((await native({ ...x, password: "X".repeat(43) }, "GET", path)).status, 401);
  assert.equal((await read("GET", path, { "x-fixture-desktop": "ended" })).status, 401);
  for (const h of [{ cookie: "no=1" }, { origin }, { "sec-fetch-mode": "navigate" }]) assert.equal((await read("GET", path, h)).status, 403);
  for (const segment of [".env", "device.pem", "desktop.ini", "NUL.txt", "package.cmd", "twins.txt", "a%2Fb", "a%5Cb"])
    assert.equal((await read("GET", segment)).status, 404, segment);
  const rootListing = await list();
  assert.equal(rootListing.status, 207);
  assert.match(rootListing.text(), /Rêve &amp; 100% #1.txt/);
  assert.ok(rootListing.text().includes(path));
  assert.doesNotMatch(rootListing.text(), /\.env|device.pem|package.cmd|NUL\.txt|http:\/\/|desktop.ini/);
  assert.equal(rootListing.text().match(/<d:response>/g).length, 5);
  for (const [row, stem, ext, content] of [
    [a, "Twins", ".txt", "First"],
    [b, "twins", ".TXT", "Second"],
  ]) {
    const alias = stem + " (" + row.id.slice(-8) + ")" + ext;
    assert.ok(rootListing.text().includes(alias));
    assert.equal((await read("GET", encodeURIComponent(alias))).text(), content);
  }
  const xml = `<d:propfind xmlns:d="DAV:" xmlns:m="urn:admetos:custom"><d:prop><d:getetag/><d:getcontentlength/><m:details/></d:prop></d:propfind>`;
  const detail = await list({ Depth: "0" }, xml, path);
  assert.equal(detail.status, 207);
  assert.match(detail.text(), /HTTP\/1\.1 404 Not Found/);
  assert.match(detail.text(), /HTTP\/1\.1 200 OK/);
  assert.match(detail.text(), /xmlns:x="urn:admetos:custom"/);
  assert.ok(detail.text().includes(">" + bytes.length + "<"));
  assert.equal((await list({ Depth: "infinity" })).status, 403);
  assert.equal((await list({}, "x".repeat(8193))).status, 413);
  assert.equal((await list({}, "<!DOCTYPE tests>" + xml)).status, 400);
  assert.equal((await list({}, "<broken/>")).status, 400);
  const head = await read("HEAD", path);
  assert.equal(head.status, 200);
  assert.equal(head.bytes.length, 0);
  assert.equal(+head.h["content-length"], bytes.length);
  assert.match(head.h["cache-control"], /no-store/);
  const etag = head.h.etag;
  assert.equal((await read("GET", path, { "if-none-match": etag })).status, 304);
  assert.equal((await read("GET", path, { "if-match": '"old"' })).status, 412);
  assert.equal((await read("GET", path, { "if-modified-since": head.h["last-modified"] })).status, 304);
  assert.ok((await read("GET", encodeURIComponent(name.normalize("NFD")))).bytes.equals(bytes));
  assert.ok((await read("GET", path, { "if-range": '"old"', range: "bytes=1-3" })).bytes.equals(bytes));
  const mid = await read("GET", "Blue%20%26%20Gold/sample.bin", { range: "bytes=" + (size - 10) + "-" + (size + 26) });
  assert.equal(mid.status, 206);
  assert.ok(mid.bytes.equals(big.subarray(size - 10, size + 27)));
  assert.equal(mid.h["content-range"], `bytes ${size - 10}-${size + 26}/${big.length}`);
  for (const method of ["HEAD", "GET"]) assert.equal((await read(method, path, { range: "bytes=50000-" })).status, 416);
  assert.equal((await personal.get("/desktop")).connections.find((row) => row.id === x.id).state, "active");
  useClient(x);
  await personal.post("/items/" + file.id + "/move", { folder: null });
  assert.equal((await read("GET", path)).status, 404);
  await personal.post("/items/" + sub + "/move", { folder: null });
  assert.equal((await read("GET", "Blue%20%26%20Gold/steps.md")).status, 404);
  await personal.post("/items/" + sub + "/move", { folder: root });
  await personal.post("/items/" + file.id + "/move", { folder: root });
} finally {
  await personal.post("/desktop", disconnect);
}
assert.equal((await list()).status, 401);
const reissue = (await personal.post("/desktop", connect)).setup;
await personal.post("/items/" + root + "/trash");
assert.equal((await native(reissue, "GET", path)).status, 401);

const prev = await owner.get("/desktop");
assert.ok(!prev.enabled);
const teamRoot = (await member.post("/folders", { name: "Team " + tag })).id;
const forMember = { ...connect, actor: lena, root: teamRoot };
const enable = { op: "policy", actor: team, enabled: true, revision: prev.revision };
await member.request("/desktop", forMember, 403);
await member.request("/desktop", { ...enable, actor: lena }, 403);
await owner.request("/desktop", enable, 403, { "x-fixture-desktop": "demoted" });
const enabled = await owner.post("/desktop", enable);
try {
  await owner.request("/desktop", enable, 409);
  const { setup: y } = await member.post("/desktop", forMember);
  const roster = await owner.get("/desktop");
  assert.equal(roster.connections.find((r) => r.id === y.id).user, lena.person);
  assert.equal((await native(y, "PROPFIND", "", { Depth: "0" })).status, 207);
  await owner.post("/desktop", { ...disconnect, actor: team, id: y.id });
  assert.equal((await native(y, "PROPFIND", "", { Depth: "0" })).status, 401);
  const { setup: z } = await member.post("/desktop", forMember);
  await owner.post("/desktop", { ...enable, revision: enabled.revision, enabled: false });
  assert.equal((await native(z, "PROPFIND", "", { Depth: "0" })).status, 401);
} finally {
  const state = await owner.get("/desktop");
  if (state.enabled) await owner.post("/desktop", { ...enable, revision: state.revision, enabled: false });
  await member.post("/items/" + teamRoot + "/trash");
}
console.log("Desktop connections enforced session, policy, XML, folder boundaries, safe aliases, conditional reads, 8 MiB seek and revocation");
