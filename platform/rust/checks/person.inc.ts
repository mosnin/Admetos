// Pinned in-process test fixture only. This code never runs in an app.
import { spawn as spawnPrivate } from "node:child_process";
import { createInterface as privateReader } from "node:readline";
import { consent as allowLogin, queryOf as savedQuery } from "@admetos/accounts/test/helpers.js";
import { signIn as directLogin } from "@admetos/sdk/signin";

async function directBrowser(
  w: DemoWorld, owner: { browser: Browser; orgId: string },
  product: {clientId: string; clientSecret?: string},
  installation: NonNullable<Awaited<ReturnType<typeof activeInstallation>>>,
) {
  const orgId = owner.orgId;
  const entry = w.env.sqlite.prepare(`select o.id as orgId, m.userId, m.role, v.version
     from organization o join member m on m.organizationId=o.id
     join membershipVersion v on v.organizationId=o.id and v.userId=m.userId
     where o.id = ?`).get(orgId) as { orgId: string; userId:string; role:string; version:number };
  if (entry.role !== "owner" || entry.version !== 1 || installation.organizationId !== entry.orgId) {
    throw new Error("Independent directory mismatch");
  }
  const client = directLogin({ issuer:ISSUER, manifest:notes.manifest, clientId:product.clientId,
    clientSecret:product.clientSecret!, redirectUri:notes.manifest.auth.redirectUris[0]!,
    store:memoryStore(), scopes:["openid","context:read","context:write"],
    fetch:w.accountsFetch, jwks:w.jwks });
  const start = await client.begin({ expectedOrgId: orgId });
  expect(start.status).toBe(303);
  const browser = owner.browser;
  let page = await follow(browser,location(start));
  if(new URL(page.url).pathname === "/select-org"){
    const selected = await browser.post("/select-org",{organizationId:orgId,oauth_query:savedQuery(page.url)});
    page = await follow(browser,location(selected));
  }
  const callback = new URL(page.url).pathname === "/consent" ? await allowLogin(browser,page.url) : page.url;
  if (!callback.startsWith(notes.manifest.auth.redirectUris[0]+"?")) {
    console.info("Direct check stopped at callback");
    throw new Error("Direct check did not reach callback");
  }
  const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const finish = () => client.finish(new Request(callback, { headers:{cookie} }));
  const who = await finish();
  const sid = who.access.sid;
  if(!sid || who.identity.sid!==sid || who.access.sub!==entry.userId ||
     who.access.app!==notes.manifest.id || who.access.org.id!==orgId ||
     who.access.org.role!==entry.role || who.access.org.membershipVersion!==entry.version) {
    throw new Error("Member not confirmed");
  }
  await expect(finish()).rejects.toMatchObject({code:"unauthenticated"});
  console.info("Direct check login confirmed");
  const keys = await (await w.env.app.request(ISSUER+"/.well-known/jwks.json")).json();
  const writer = spawnPrivate("/gateway-check",[],{ cwd:"/tmp",timeout:65_000,env:{} });
  const closed = new Promise<number | null>((resolve)=>{
    writer.once("error",()=>resolve(null));
    writer.once("exit",resolve);
  });
  writer.stdin.on("error",()=>writer.kill());
  writer.stderr.on("data",(data:Buffer)=>{
    if (/^Private gateway check stopped \([A-Za-z]+\)\.$/.test(data.toString().trim())) console.info(data.toString().trim());
  });
  const stream = privateReader({input:writer.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  async function exchange(frame:unknown){
    const value=JSON.stringify(frame);
    if(Buffer.byteLength(value)>524_288) throw new Error("Large frame");
    writer.stdin.write(value+"\n");
    const answer=await stream.next();
    if(answer.done || Buffer.byteLength(answer.value)>1024) throw new Error("Private peer stopped");
    return JSON.parse(answer.value);
  }
  try{
    const at=Date.now();
    const snapshot={snapshotVersion:1,appId:installation.appId,orgId,observedAt:at,expiresAt:at+60_000,
      installation:{accountsId:installation.id,accountsGeneration:installation.generation,
        grant:{installationId:"local_test",revision:1},scopes:installation.scopes,status:installation.status,
        validFrom:Math.floor(installation.updatedAt.getTime()/1000)}};
    const result=await exchange({flow:"direct",issuer:ISSUER,client:product.clientId,keys,snapshot,
      member:entry.userId,membershipVersion:entry.version,role:entry.role,session:sid,access:who.credentials().accessToken});
    expect(result).toEqual({commits:1,replay:true,inspected:true});
    console.info("Direct check record confirmed");
    const exit = await browser.fetch("/sign-out",{
      method:"POST",headers:{origin:ISSUER,"content-type":"application/json"},body:"{}",
    });
    expect(exit.status).toBe(200);
    const messages=w.env.deliveries.filter(d=>d.uri===notes.manifest.auth.backchannelLogoutUri);
    expect(messages.length).toBe(1);
    const notice=await client.verifyLogoutToken(messages[0]!.token);
    if(notice.sid!==sid || notice.sub!==entry.userId) throw new Error("Logout mismatch");
    const form=new URLSearchParams({ logout_token: messages[0]!.token });
    const end=await exchange({sid:notice.sid,sub:notice.sub,
      type:"application/x-www-form-urlencoded;charset=UTF-8",form:String(form)});
    expect(end).toEqual({logout:true,denied:4,events:1});
    writer.stdin.end();
    expect(await closed).toBe(0);
    console.info("Direct check complete "+JSON.stringify({...result,...end}));
  }finally{
    if(writer.exitCode===null)writer.kill();
    await closed;
  }
}
