// Produce an offline replay for the web guide. Only synthetic sessions, no browser secrets in the result.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const local = name => {
  const file = require.resolve(name);
  assert(file.startsWith(project + sep), "Use a self-contained installation");
  return import(pathToFileURL(file).href);
};
const { webFixture } = await local("@admetos/conformance");
const { memoryStore } = await local("@admetos/sdk/storage");
const { webSessions, webSessionHome } = await local("@admetos/sdk/web");
const origin = "https://demo.example";
const test = await webFixture({
  manifestVersion: 1, id: "demo", name: "Demo", description: "Browser session replay.",
  homepage: origin, publisher: { name: "Demo", url: origin },
  auth: { scopes: ["openid"], redirectUris: [origin + "/callback"], backchannelLogoutUri: origin + "/end" },
});
const { issuer, clientId } = test.options;
const first = { ...test.person, sessionId: "session-test-12" };
const other = { ...test.person, sessionId: "session-test-2568" };
const home = who => webSessionHome({ appId: "demo", issuer, clientId, ...who });
assert.equal(home(first), "v1/956829");
assert.equal(home(first), home(other));

function browser(response, key) {
  return response.headers.getSetCookie().find(value => value.startsWith("__Host-admetos-demo-" + key + "=")).split(";")[0];
}
const post = (cookie = "") => new Request(origin + "/", { method: "POST", headers: { cookie, origin } });
const get = cookie => new Request(origin + "/", { headers: { cookie } });
const expected = {
  active: [true, true, true],
  local: [false, true, true],
  delivered: [false, false, true],
  repeated: [false, false, true],
  early: [false, false, true],
  missed: [true, true, true],
  expired: [false, false, false],
  withdrawn: [false, false, false],
};

async function replay(event) {
  const owners = new Map();
  let allowed = true;
  const app = () => webSessions({
    ...test.options, returnTo: origin + "/",
    current: () => allowed ? { revision: 1, installationId: "ins_example" } : null,
    store(address) {
      if (!owners.has(address)) owners.set(address, memoryStore());
      return owners.get(address);
    },
  });
  let web = app();
  async function authorize(who) {
    const start = await web.begin(post());
    const url = test.authorize(start.headers.get("location"), who);
    return new Request(url, { headers: { cookie: browser(start, "pending") } });
  }
  const left = browser(await web.finish(await authorize(first)), "session");
  const callback = await authorize(first);
  const right = browser(await web.finish(await authorize(other)), "session");
  const notice = await test.logout(first);
  let middle = null;
  if (event === "early") {
    assert.equal((await web.backchannel(notice)).status, 200);
    web = app();
    await assert.rejects(web.finish(callback), { code: "unauthenticated" });
  } else {
    middle = browser(await web.finish(callback), "session");
    assert.equal(new Set([left, middle, right]).size, 3);
  }
  if (event === "delivered" || event === "repeated") {
    assert.equal((await web.backchannel(notice.clone())).status, 200);
    web = app();
    if (event === "repeated") assert.equal((await web.backchannel(notice)).status, 200);
  }
  if (event === "local") {
    const reply = await web.end(post(left), (await web.read(get(left))).csrf());
    assert.equal(reply.status, 303);
  }
  allowed = event !== "withdrawn";
  // Deliberately withhold the generated notice in "missed". Observe expiry before any cleanup.
  const real = Date.now;
  try {
    if (event === "expired") Date.now = () => real() + 901_000;
    const result = [];
    for (const cookie of [left, middle, right]) {
      const viewer = cookie && await web.read(get(cookie));
      if (viewer) assert.equal(viewer.principal.id, first.subject);
      result.push(Boolean(viewer));
    }
    assert.deepEqual(result, expected[event], event);
    return result;
  } finally { Date.now = real; }
}

const outcomes = {};
for (const event of Object.keys(expected)) outcomes[event] = await replay(event);
console.log(JSON.stringify({ webFlowVersion: 1, home: home(first),
  sessions: [first.sessionId, first.sessionId, other.sessionId], outcomes }, null, 2));
