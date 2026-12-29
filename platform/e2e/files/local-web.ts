// Loopback integration fixture. Imported only by the e2e config. Production
// session verification and Files routes run unchanged. The identity provider,
// members directory, unrelated panels and other workspace products are stubs.
import {localDevice} from "./local-device";
import { WorkerEntrypoint } from "cloudflare:workers";
import web, { type Env, SESSION_COOKIE } from "../../apps/web/worker/index";
import { driveApi } from "../../apps/web/worker/drive";
import { checkFilesContext, staleContext } from "../../apps/web/worker/files-identity";
import { driveCallerOf } from "../../apps/web/worker/shapes";
import { seal, sealKey } from "../../apps/web/worker/seal";
import { memoryStorage, type SessionRecord, Vault } from "../../apps/web/worker/vault";

// Messages exist only inside the test isolate. No SMTP, network or production keys.
const localCodes=new Map<string,string>();
export class LocalFilesMail extends WorkerEntrypoint<{TEST_ONLY:string}>{
  async fetch(request:Request){
    if (this.env.TEST_ONLY!=="files-loopback" || request.url!=="https://files-mail.internal/code" || request.method!=="POST")
      return new Response(null,{status:404});
    const {to,text}=await request.json<{to:string;text:string}>();
    const code=/^([0-9]{8})$/m.exec(text)?.[1];
    if (!/^visitor[a-z0-9]{8}@example\.test$/.test(to)||!code||localCodes.size>=20)return new Response(null,{status:400});
    localCodes.set(to,code);
    return new Response(null,{status:202});
  }
}
const survey={name:"Notes",app:"notes",action:"form",label:"Team survey",start:{kind:"form",url:"https://notes.example.test/designer",purpose:"Collect responses from a team",responses:"https://notes.example.test/responses"}};
const excerptTool={id:"excerpt",label:"Make an excerpt",types:["text/plain"],purpose:"Save an independent excerpt",access:"read",creates:"note",url:"https://notes.example.test/excerpt"};
const clipTool={id:"trim",label:"Trim clip",types:["video/webm"],purpose:"Save a separate clip in Files",access:"read",creates:"clip",url:"https://notes.example.test/clip"};
const viewerTool={id:"format",label:"Format text",types:["text/plain"],purpose:"Format this note and save a revision",access:"edit",url:"https://notes.example.test/format"};
const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(11)));
const identity = (which: string | null): SessionRecord => {
  const synthetic = /^reader[0-9]{2}$/.test(which??"") ? which : null;
  const who = synthetic ?? (which === "reviewer" ? "Lee" : which === "member" ? "Lena" : which === "other" ? "Eli" : "Robin");
  const personal = which === "personal";
  const workspace = which === "other" ? "two" : which === "publishing" ? "publishing" : personal ? "personal" : "studio";
  return {
    sub: "usr_" + who.toLowerCase(),
    sid: "session_" + who + "_" + workspace,
    name: who,
    email: who.toLowerCase() + "@example.test",
    emailVerified:which!=="unverified",
    createdAt: Date.now(),
    refreshToken: "local-fixture",
    org: {
      id: "org_" + workspace,
      name: personal ? "Robin’s files" : which === "publishing" ? "Publishing" : "Studio",
      slug: personal ? "p-123456789012" : workspace,
      role: which === "reviewer" ? "admin" : synthetic || which === "member" ? "member" : "owner",
      personal,
    },
  };
};

export default {
  async fetch(request: Request, env: Env & { TEST_ONLY: string; STORE: Fetcher }) {
    const url = new URL(request.url);
    if (env.TEST_ONLY !== "files-loopback" || !["127.0.0.1", "localhost"].includes(url.hostname)) return new Response(null, { status: 404 });
    const path = url.pathname;
    if(path.startsWith("/visit/"))return env.STORE.fetch(new Request("https://127.0.0.1:8786"+path+url.search,request));
    if(path==="/api/test-only/visitor-mail"&&request.method==="POST"&&request.headers.get("x-fixture-mail")==="local"){
      const to=await request.text(),code=localCodes.get(to);
      localCodes.delete(to);
      return new Response(code,{status:code?200:404});
    }
    if (path === "/api/test-only/ready") return new Response("files-loopback");
    if(path==="/api/test-only/metrics")return env.STORE.fetch(request);
    if(path.startsWith("/v1/selections/")&&request.headers.get("authorization")==="Bearer loopback-notes")return env.STORE.fetch(request);
    if (/^\/(?:z|l|c)\//.test(path)) return env.STORE.fetch(request);
    if (path.startsWith("/files-readers/")) {
      if (request.headers.get("cookie")?.includes("parser-canary=")) return new Response(null, { status: 403 });
      return web.fetch(request, env);
    }
    if (!path.startsWith("/api/") && !path.startsWith("/r/")) return env.ASSETS.fetch(request);
    // Native downloads in Chromium can omit Playwright's additional headers.
    // Use a synthetic session cookie in tests exercising that path.
    const session = request.headers.get("cookie")?.match(/(?:^|;\s*)fixture-person=(member|owner|reviewer)(?:;|$)/)?.[1];
    const person = request.headers.get("x-fixture-person") ?? session ?? null;
    const record = identity(person);
    const reviewers=request.headers.get("x-fixture-cases")==="enabled"?[identity("reviewer")]:[];
    if(request.headers.get("x-fixture-session")==="second")record.sid+="_second";
    if (path.startsWith("/api/drive") && !(await checkFilesContext(request, url, record))) return staleContext();
    const team="tem_0123456789abcdefghijklmnop";
    const inTeam=request.headers.get("x-fixture-team")==="design";
    if(path==="/api/test-only/team"&&inTeam&&request.method==="POST"&&person==="owner"&&env.DRIVE){
      // Replay a fixed, synthetic Accounts event only in this loopback fixture.
      return Response.json(await env.DRIVE.accountsEvent({
        id:"evt_libraryfixture1",source:"adm://accounts",type:"com.admetos.accounts.member.teams_changed",orgid:"org_studio",
        data:{org:"org_studio",userId:"usr_lena",by:"usr_robin",role:"member",teams:[team],membershipVersion:1}
      }));
    }
    // Loopback exercise of an authenticated agent principal on the same
    // private Collab service binding used by signed-in Web sessions.
    if(path.startsWith("/api/collab/v1/") && person==="writer" && env.COLLAB){
      const binding = env.COLLAB as unknown as { request(c:unknown,m:string,path:string,b?:unknown):Promise<{body:unknown;status:number}> };
      const result=await binding.request({kind:"agent",orgId:"org_studio",id:"agt_writer01",name:"Writer"},request.method,path.slice("/api/collab".length)+url.search,request.method==="GET"?undefined:await request.json());
      return Response.json(result.body,{status:result.status});
    }
    if (path === "/api/members")
      return Response.json({
        teams: inTeam?[{id:team,name:"Design studio",members:1}]:[],
        members: [identity(null), identity("member"),...reviewers].map((r) => ({
          id: r.sub,
          name: r.name,
          email: r.email,
          teams: inTeam&&r.sub==="usr_lena"?[team]:[],
          role: r.org?.role,
          status: "active",
        })),
      });
    if (path === "/api/agents") return Response.json([]);
    if (!path.startsWith("/r/") && path!=="/api/test-only/alerts" && !/^\/api\/(session|drive|requests|collab|files-desktop)(\/|$)/.test(path))
      return Response.json({ error: "pending", waitingOn: "Unrelated test surface" }, { status: 501 });
    if(path.endsWith("/open-with")&&request.headers.get("x-test-viewer")==="notes"&&request.method==="GET"&&person!=="guest"){
      return (await driveApi(request,env.DRIVE,record,url,key,undefined,async(_,type)=>[viewerTool,excerptTool,clipTool].filter(t=>t.types.includes(type)).map(t=>({app:"notes",label:t.label,action:t.id,url:t.url}))))??new Response(null,{status:404});
    }
    if (path === "/api/drive/picker" || path === "/api/drive/actions" || (path.startsWith("/api/drive/") && path.endsWith("/shares") && request.method==="POST")) {
      if (person === "guest") return new Response(null, { status: 401 });
      if (request.method !== "POST" || request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
      const readers = request.headers.get("x-fixture-directory")==="readers"
        ? Array.from({length:32},(_,i)=>identity("reader"+String(i).padStart(2,"0"))) : [];
      const same=[identity(null),identity("member"),identity("other"),identity("personal"),...reviewers,...readers].filter(r=>r.org?.id===record.org?.id);
      const directory=async()=>Object.assign(new Map(same.map(r=>[r.sub,r.name])),{roles:new Map(same.map(r=>[r.sub,r.org!.role]))});
      const response = await driveApi(request, env.DRIVE, record, url, key, directory, undefined, async (target) =>
        target.app === "notes" && target.workspace === "org_studio" && target.origin === "https://notes.example.test"
          ? { ...target, name: "Notes" }
          : target.app==="candor"&&target.workspace==="org_studio"&&target.origin==="https://candor.sh"&&target.mode==="copy"?{...target,name:"Candor"}:null,
        env.COLLAB,
        async urn=>record.org?.id==="org_studio"&&person!=="member"&&urn==="urn:admetos:notes:paper:example"&&request.headers.get("x-test-card")!=="removed"
         ?{urn,is:"document",title:"River study",event:"evt_01"}:null,
      );
      return response ?? new Response(null, { status: 404 });
    }
    const vault = new Vault(memoryStorage(), async () => ({ error: "invalid_grant" }));
    await vault.create(record);
    const push=request.headers.get("x-files-device")==="local"&&person!=="guest"?localDevice(env,record,vault):undefined;
    if(path==="/api/test-only/alerts")return push?push.check():new Response(null,{status:404});
    const desktopSession = async (sid:string) => {
      if (request.headers.get("x-fixture-desktop")==="ended") return null;
      const user=[record,...["owner","member","other","personal"].map(identity)].find(r=>r.sid===sid||r.sid+"_second"===sid);
      if(!user) return null;
      const c=driveCallerOf(user);
      if(c&&request.headers.get("x-fixture-desktop")==="demoted")c.role="member";
      return c;
    };
    const fixture = {
      ...env,...push?.keys,
      FILES_IDENTITY: {
        resolve: async (input: import("@admetos/contracts").FilesIdentityRequest) => {
          if (input.person !== record.sub || input.session !== record.sid || input.workspace !== record.org?.id) return null;
          if (request.headers.get("x-fixture-membership")==="ended") return null;
          const choices = input.list && record.sub==="usr_robin" ? ["personal","publishing","owner"].map(value => identity(value).org!) : [record.org];
          return {workspace:record.org, workspaces:choices, verified:record.emailVerified};
        }
      },
      APP_ORIGIN: url.origin,
      SESSION_KEY: key,
      VAULT: { idFromName: (s: string) => s, get: (s:string) => Object.assign(push?.vault??vault,{desktopSession:()=>desktopSession(s)}) },
    } as unknown as Env;
    const headers = new Headers(request.headers);
    const native = path.startsWith("/api/files-desktop/");
    if (!native) headers.delete("cookie");
    if (person !== "guest" && !native)
      headers.set("cookie", SESSION_COOKIE + "=" + (await seal(await sealKey(key), SESSION_COOKIE, { sid: record.sid, sub: record.sub }, 600)));
    return web.fetch(new Request(request, { headers }), fixture);
  },
};

export class LocalFilesDirectory extends WorkerEntrypoint {
 async principal(input:import("@admetos/contracts").FilesAuthorityQuery) {
   if (input.kind==="agent") return input.id==="agt_writer01" && input.org==="org_studio" ? {kind:"agent"} : null;
   if (input.kind==="app") return ["notes","candor"].includes(input.id) && input.org==="org_studio" ? {kind:"app",personal:false} : null;
   const reader=/^usr_reader[0-9]{2}$/.test(input.id) ? input.id.slice(4):"member";
   const record=["owner","member","reviewer","personal","other","publishing",reader].map(identity)
     .find(r=>r.sub===input.id && r.org?.id===input.org);
   return record?{kind:"person",role:record.org!.role,personal:record.org!.personal}:null;
 }
 async fileTemplates(org:string){return org==="org_studio"?[survey]:[];}
 async fileTarget(org:string,urn:string){
  return org==="org_studio"&&urn==="urn:admetos:notes:paper:example"?{name:"Notes",app:"notes",is:"document",url:"https://notes.example.test/paper/example",epoch:"ins_test.1"}:null;
 }
 async fileInstallation(org:string,app:string,origin:string) {
  return org==="org_studio"&&app==="notes"&&origin==="https://notes.example.test"?{name:"Notes",epoch:"ins_test.1",actions:{share:true,run:[viewerTool,excerptTool,clipTool],create:[{id:"clip",label:"Save a clip",type:"video/webm",extensions:[".webm"],maxBytes:1000000},{id:survey.action,label:survey.label,start:survey.start,type:"text/plain",extensions:[".txt"],maxBytes:50000},{id:"note",label:"Save a note",type:"text/plain",extensions:[".txt"],maxBytes:50000}]}}:null;
 }
}

/** Optional fixture, bound only by processor-config.mjs. A loopback relay
 * sends generated documents to a container with no network or credentials. */
export class LocalFilesProcessor extends WorkerEntrypoint<{TEST_ONLY:string}>{
 async fetch(request:Request){
   const path=new URL(request.url).pathname;
   if(this.env.TEST_ONLY!=="files-loopback"||request.method!=="POST"||!["/text","/render","/scan","/searchable","/visual","/objects","/transcribe"].includes(path)||!request.body)return new Response(null,{status:404});
   const length=Number(request.headers.get("x-files-length"));
   if(!Number.isInteger(length)||length<=0||length>128*1024**2)return new Response(null,{status:413});
   return fetch((path==="/scan"?"http://127.0.0.1:8797":"http://127.0.0.1:8796")+path,{method:"POST",body:request.body,headers:request.headers,redirect:"manual"});
 }
}
