import assert from "node:assert/strict";
import { memoryStore } from "@admetos/sdk/storage";
import { localWebsite } from "./dist/local-web.js";
import { registry } from "./dist/server.js";

const store = memoryStore();
const { fixture, page, post, site, signIn } = await localWebsite(store);
const { subject, org } = fixture.person;

// This synthetic grant belongs only in an offline exercise.
await assert.rejects(signIn(), /could not sign in/);
store.transaction(tx => {
  registry.install(tx, { orgId: org.id, accountsId: "ins_sample", scopes: ["context:read"], expectedRevision: 0 });
  assert.ok(registry.enroll(tx, { orgId: org.id, userId: subject, role: org.role }));
});
const first = await signIn(), second = await signIn();
const form = async cookie => {
  const html = await (await page(cookie)).text();
  return /name="csrf" value="([^"]+)"/.exec(html)?.[1];
};
const csrf = await form(first);
assert.ok(csrf);
assert.equal((await post("/layout", first, { csrf, layout: "compact" })).status, 303);
assert.match(await (await page(second)).text(), /value="compact" checked/);
console.log("Two signed-in browsers can see the same reading preference.");
assert.equal((await post("/sign-out", first, { csrf })).status, 303);
assert.equal(await form(first), undefined);
assert.ok(await form(second));
const notice = await fixture.logout();
assert.equal((await site.fetch(notice.clone())).status, 200);
assert.equal((await site.fetch(notice)).status, 200);
assert.equal(await form(second), undefined);
console.log("Local sign-out ended one browser. An Accounts logout ended the other.");
