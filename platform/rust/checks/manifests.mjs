// Compare native manifest handling to the installed app kit.
// Supply one local manifest or an array of manifests on stdin. No URL
// is fetched. No application modules or tools are loaded or invoked.
import assert from "node:assert/strict";
import { mock } from "node:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { checkManifest } from "@admetos/sdk";
import { canonicalJson, argumentsHash, formatUrn } from "@admetos/contracts";
import { mockIssuer } from "@admetos/conformance";
import { geometry } from "@admetos/sdk/geometry";

const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > 16 * 1024 * 1024) throw new Error("Manifest review exceeds input budget");
  chunks.push(chunk);
}
const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
const list = Array.isArray(input) ? input : [input];
assert(list.length && list.length <= 256);
const issuer = await mockIssuer("https://accounts.example.invalid");
const counts = (keys) => Object.fromEntries([...new Set(keys)].sort().map(k => [k, keys.filter(x => x===k).length]));
const sum = (raw) => createHash("sha256").update(raw).digest("hex");
const identifier = (key) => typeof key === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(key);
function screen(item) {
  if (["destructive","external"].includes(item.effect)) return item.effect;
  if (!["read","write"].includes(item.effect) || !identifier(item.name)) return "unsupported";
  if (Object.keys(item).some(k => !["name","effect","target"].includes(k))) return "extended";
  if (!Object.hasOwn(item,"target")) return "noTarget";
  const key = item.target?.argument;
  if (!identifier(key) || key.length > 64 || Object.keys(item.target).length !== 1 ||
      ["__proto__", "prototype", "constructor", "_meta"].includes(key)) return "unsupported";
  return item.effect;
}
// Compare current and earlier packs at a fixed instant. The independent
// clock.mjs check crosses a second boundary and enforces the strict maximum
// on the same native verifier.
mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
const results = [];
for (const [index, raw] of list.entries()) {
  const checked = checkManifest(raw);
  assert(checked.ok, "Use checked application manifests");
  const m = checked.manifest;
  const audience = "urn:admetos:app:" + m.id;
  const scope = m.auth.scopes.join(" ");
  const botScopes = m.auth.agents?.scopes;
  const agentScope = botScopes?.join(" ") ?? "org:read";
  const points = [];
  for (const object of m.objects) {
    for (const orgId of ["org_test0001","org_second02"]) for (const id of ["sample-1","sample-2"]) {
      const urn = formatUrn(m.id,object.kind,id);
      const routes = [0,1,12,24].map(depth => geometry({geometryVersion:1,revision:13,depth,splits:[]}).route(orgId,urn));
      points.push([routes[0].home,routes.map(x => x.cell)]);
    }
  }
  const tools = m.mcp?.tools ?? [];
  const classes = tools.map(screen);
  const row = { digest: await argumentsHash(m), classes, points, people:m.auth.scopes.length,
    agents:botScopes?.length ?? 0, signedPeople:1, signedAgents:botScopes ? 1 : 0,
    refused:botScopes ? 4 : 5, retired:botScopes ? 2 : 1 };
  const body = { manifest:m, keys:issuer.publicJwks,
    person: await issuer.accessToken({audience,scope}),
    agent: await issuer.agentToken({audience,scope:agentScope}),
    foreign: await issuer.accessToken({audience:audience+"-other",scope}),
    logout: await issuer.logoutToken({audience,sid:"closed"}),
    delegated: await issuer.accessToken({audience,scope,act:{sub:"usr_actor"}}),
    personalScope: await issuer.agentToken({audience,scope:"openid"}),
    now:Math.floor(Date.now()/1000)
  };
  const answer = spawnSync("/inspect-manifest", [], {
    input:JSON.stringify(body),encoding:"utf8",timeout:90_000,maxBuffer:1024*1024,
    stdio:["pipe","pipe","pipe"]
  });
  for (const field of ["person","agent","foreign","delegated","personalScope"]) {
    const {iat,exp} = JSON.parse(Buffer.from(body[field].split(".")[1],"base64url").toString());
    assert.equal(iat, body.now);
    assert.equal(exp-iat,300);
  }
  assert.ifError(answer.error);
  // Do not print child input, output, diagnostics or credentials on failure.
  assert.equal(answer.status,0,"Native check did not complete at entry " + index);
  assert.equal(answer.stderr.length,0);
  assert(answer.stdout === canonicalJson(row)+"\n","Different result at entry " + index);
  const hasScope = (effect, s) => s?.includes("context:"+effect) ?? false;
  const possible = (s) => classes.filter(c => ["read","write"].includes(c) && hasScope(c,s)).length;
  results.push({index,digest:row.digest,receipt:sum(answer.stdout),objects:m.objects.length,
    routes:points.length*4,tools:classes.length,effects:counts(tools.map(t=>t.effect)),
    screens:counts(classes),people:row.people,agents:row.agents,
    personCandidates:possible(m.auth.scopes),agentCandidates:possible(botScopes),
    signedPeople:row.signedPeople,signedAgents:row.signedAgents,refused:row.refused,retired:row.retired});
}
mock.timers.reset();
console.log(JSON.stringify({node:process.version,records:results}));
