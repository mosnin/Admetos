import { afterEach, describe, expect, it, vi } from "vitest";
import { filesClient, filesUrl, pickFile,pickFiles,pickFolder,createInFiles,shareInFiles } from "../src/files.js";

const origin = "https://app.admetos.org";
const input = { app: "pages", workspace: "org_a" };
const id = "fil_aaaaaaaaaaaaaaaa";
const file = { id, urn: "urn:admetos:drive:file:" + id, versionId: "ver_bbbbbbbbbbbbbbbb", mediaType: "text/plain", bytes: 42, name: "Notes.txt" };

function windowFixture() {
  const popup = {
    closed: false,
    postMessage: vi.fn(),
    close() {
      this.closed = true;
    },
  };
  let link = "";
  const target = new EventTarget();
  vi.stubGlobal(
    "window",
    Object.assign(target, {
      location: new URL("https://pages.example.test/work"),
      open: (href: string) => {
        link = href;
        return popup;
      },
    }),
  );
  return {
    popup,
    url: () => new URL(link),
    post: (over: Record<string, unknown> = {}, from: unknown = popup, sourceOrigin = origin) => {
      const request = new URL(link).searchParams.get("request");
      target.dispatchEvent(
        Object.assign(new Event("message"), {
          source: from,
          origin: sourceOrigin,
          data: { type: "admetos.files.selection", mode: "reference", ...input, request, file, ...over },
        }),
      );
    },
  };
}
afterEach(() => vi.unstubAllGlobals());
describe("Files picker SDK", () => {
  it("accepts only the picker window and exact origin, request, workspace and app", async () => {
    const h = windowFixture();
    const promise = pickFile(input);
    expect(h.url().pathname).toBe("/files");
    expect(h.url().searchParams.get("origin")).toBe("https://pages.example.test");
    h.post({ file: null }, {});
    h.post({ file: null }, h.popup, origin + ".example.test");
    h.post({ file: null, app: "wrong" });
    h.post({ file: null, workspace: "org_b" });
    h.post({ file: null, mode: "copy" });
    h.post({ file: null, request: "old" });
    h.post({ file: { ...file, id: "broken" } });
    expect(h.popup.closed).toBe(false);
    h.post();
    expect(await promise).toEqual(file);
    expect(h.popup.closed).toBe(true);
  });
  it("handles cancellation and abort, and never trusts redirects or invalid ids", async () => {
    const h = windowFixture();
    const cancel = pickFile(input);
    h.post({ file: null });
    expect(await cancel).toBeNull();
    const again = windowFixture();
    const stop = new AbortController();
    const pending = pickFile({ ...input, signal: stop.signal });
    stop.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(again.popup.closed).toBe(true);
    await expect(pickFile({ ...input, webOrigin: "https://example.org/other" })).rejects.toThrow();
    expect(() => filesUrl("urn:admetos:other:file:" + id)).toThrow();
    expect(() => filesClient({ apiOrigin: "http://example.test", accessToken: async () => "mock" })).toThrow();
  });
});

describe("scoped selections",()=>{
 it("validates multi-select against count, type, size, prior selection and partial failures",async()=>{
  const h=windowFixture();
  const second={...file,id:"fil_zzzzzzzzzzzzzzzz",urn:"urn:admetos:drive:file:fil_zzzzzzzzzzzzzzzz"};
  const options={...input,rules:{maxFiles:2,maxTotalBytes:50,maxBytes:45,accept:[".txt"]},selected:[id],initialFolder:"fld_abcdefghijklmnop",query:"region"};
  const answer=pickFiles(options);
  expect(h.url().searchParams.get("multiple")).toBe("1");
  expect(h.url().searchParams.get("suggest")).toBe(id);
  expect(h.url().searchParams.get("folder")).toBe(options.initialFolder);
  expect(h.url().searchParams.get("q")).toBe("region");
  h.post({files:[file,second],failed:[]});
  h.post({files:[file,file],failed:[]});
  h.post({files:[{...file,name:"x.bin"}],failed:[]});
  h.post({files:[{...file,workspace:"org_b"}],failed:[]});
  expect(h.popup.closed).toBe(false);
  const result={files:[file],failed:[{id:second.id,error:"conflict"}]};
  h.post(result);
  expect(await answer).toEqual(result);
  await expect(pickFiles({...input,rules:{maxFiles:200}})).rejects.toThrow();
 });
 it("accepts writable folders only from that account and builds a workspace-aware link",async()=>{
   const h=windowFixture();
   const result=pickFolder({...input,rules:{writable:true}});
   const folder={id:"fld_aaaaaaaaaaaaaaaa",urn:"urn:admetos:drive:folder:fld_aaaaaaaaaaaaaaaa",workspace:input.workspace,name:"Folder",writable:true};
   h.post({mode:"folder",folder:{...folder,writable:false}});
   h.post({mode:"folder",folder:{...folder,workspace:"org_x"}});
   expect(h.popup.closed).toBe(false);
   h.post({mode:"folder",folder});
   expect(await result).toEqual(folder);
   const url=new URL(filesUrl(folder));
   expect(url.searchParams.get("workspace")).toBe(input.workspace);
   expect(url.searchParams.get("folder")).toBe(folder.id);
 });
 it("posts the registered action and session identity separately from a validated launch ID",async()=>{
    const grant = "fga_" + "2".repeat(32);
    const requests: Request[] = [];
    const client = filesClient({
      accessToken: async() => "fresh",
      fetch: async(url,init) => {
        requests.push(new Request(url,init));
        return Response.json({});
      }
    });
    const input = {
      person: "usr_alice", workspace: "org_studio", action: "revise",
      url: "https://notes.example.test/revise", access: "edit" as const
    };
    expect(() => client.openAction(grant + "/extra", input)).toThrow();
    await client.openAction(grant,input);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.url).toMatch("/v1/selections/" + grant + "/open");
    expect(request.headers.get("authorization")).toBe("Bearer fresh");
    expect(await request.json()).toEqual(input);
 });
 it("binds reads, metadata and upload initiation to the selected grant",async()=>{
   const grant={id:"fga_"+"a".repeat(32),action:"edit" as const,expiresAt:"2027-01-01T00:00:00.000Z"};
   const requests:{url:string;init?:RequestInit}[]=[];
   const client=filesClient({accessToken:async()=>"fresh",fetch:async(url,init)=>{
     requests.push({url:String(url),init});
     if(String(url).endsWith("/uploads"))return Response.json({error:"conflict"},{status:409});
     return Response.json({});
   }});
   await client.read({...file,grant,tracking:"latest"});
   expect(requests[0]!.url).toMatch("/v1/selections/"+grant.id+"/content");
   await client.selection(grant.id);await client.changes("12");
   expect(requests[2]!.url).toMatch("/selections?cursor=12");
   await expect(client.upload({replace:{...file,grant},name:"new.md",data:new Blob(["new"])})).rejects.toMatchObject({status:409});
   expect(requests[3]!.url).toMatch("/selections/"+grant.id+"/uploads");
   expect(JSON.parse(String(requests[3]!.init!.body))).toEqual({version:file.versionId,bytes:3});
   await expect(client.upload({replace:{...file,grant:{...grant,action:"read"}},name:"x",data:new Blob()})).rejects.toThrow();
   expect(requests).toHaveLength(4);
 });
});

describe("Files product actions",()=>{
 const options={...input,person:"usr_alice"};
 it("sends the file only to the verified window and accepts a minimum receipt",async()=>{
  const h=windowFixture();
  const blob=new File(["a".repeat(file.bytes)],"Private.txt",{type:file.mediaType});
  const pending=createInFiles({...options,action:"export",file:blob});
  const ready={type:"admetos.files.ready",product:"create",action:"export"};
  expect(h.url().href).not.toMatch(/usr_alice|Private/);
  const grant={...file,workspace:input.workspace,tracking:"latest"};
  const response={...ready,type:"admetos.files.result",status:"saved",file:grant};
  h.post(response);
  h.post(ready,h.popup,origin+".example.com");
  h.post(ready,{});
  h.post({...ready,action:"another"});
  h.post({...ready,request:"previous"});
  h.post({...ready,workspace:"org_other"});
  h.post({...ready,app:"different"});
  expect(h.popup.postMessage).not.toHaveBeenCalled();
  h.post(ready);
  h.post(ready);
  expect(h.popup.postMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({...options,file:blob,action:"export"}),origin);
  for(const change of [{grant:{id:"x"}},{workspace:"org_other"},{id:"bad"},{bytes:1},{tracking:"keep"}])
    h.post({...response,file:{...grant,...change}});
  expect(h.popup.closed).toBe(false);
  h.post({...response,file:{...grant,unexpected:"unneeded"}});
  expect(await pending).toEqual(grant);
 });
 it("shares only the outcome and handles canceled, invalid and aborted intents",async()=>{
  const h=windowFixture();
  const recipients=[{userId:"usr_bob",role:"viewer" as const}];
  const pending=shareInFiles({...options,fileId:file.urn,recipients});
  expect(h.url().href).not.toMatch(/usr_|fil_|viewer/);
  h.post({type:"admetos.files.ready",product:"share"});
  const answer={type:"admetos.files.result",product:"share"};
  h.post({...answer,status:"saved"});
  expect(h.popup.closed).toBe(false);
  h.post({...answer,status:"canceled"});
  expect(await pending).toBe("canceled");
  await expect(shareInFiles({...options,fileId:id,recipients:[...recipients,...recipients]})).rejects.toThrow();
  await expect(shareInFiles({...options,fileId:id,webOrigin:"http://other.test"})).rejects.toThrow();
  const stop=new AbortController(),abort=shareInFiles({...options,fileId:id,signal:stop.signal});
  stop.abort();await expect(abort).rejects.toMatchObject({name:"AbortError"});
 });
});
