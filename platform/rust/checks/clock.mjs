// Isolated test of mock issuer timestamp boundaries. Run through field.sh.
// Use only ephemeral mock tokens over private pipes. No actual Accounts keys.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mockIssuer } from "@admetos/conformance";
import { notes } from "./dist/contract.js";
const issuer = await mockIssuer("https://accounts.example.invalid");
const RealDate = Date;
const epoch = 1800000000;
const audience = "urn:admetos:app:field-notes";
const scope = "context:read";
const records = [];
async function withTime(start,step,fn) {
  let ticks=0;
  const now=()=>start+(step && ++ticks>1 ? 1 : 0);
  globalThis.Date=class extends RealDate {
    constructor(...args){ if (args.length===0) super(now()); else super(...args); }
    static now(){return now();}
  };
  try { return await fn(); } finally {globalThis.Date=RealDate;}
}
const person=await withTime(epoch*1000,false,async()=>({
    manifest:notes.manifest,keys:issuer.publicJwks,
    person:await issuer.accessToken({audience,scope:notes.manifest.auth.scopes.join(" ")}),
    foreign:await issuer.accessToken({audience:audience+"-other",scope}),
    delegated:await issuer.accessToken({audience,scope,act:{sub:"usr_actor"}}),
    logout:await issuer.logoutToken({audience,sid:"closed"}),
    personalScope:await issuer.agentToken({audience,scope:"openid"}),
    now:epoch+1
}));
for (const delta of [0,998,999,1000]){
  const agent=await withTime(epoch*1000+delta,true,()=>issuer.agentToken({audience,scope:notes.manifest.auth.agents.scopes.join(" ")}));
  const {exp,iat}=JSON.parse(Buffer.from(agent.split(".")[1],"base64url").toString());
  const answer=spawnSync("/inspect-manifest",[],{input:JSON.stringify({...person,agent}),
    timeout:90_000,maxBuffer:1024*1024,encoding:"utf8",stdio:["pipe","pipe","pipe"]});
  assert.ifError(answer.error);
  assert.equal(answer.stderr.length,0);
  assert.equal(answer.status,exp-iat===300 ? 0 : 1);
  assert.equal(Boolean(answer.stdout),answer.status===0);
  records.push({delta,seconds:exp-iat,accepted:answer.status===0});
}
console.log(JSON.stringify({node:process.version,records}));
