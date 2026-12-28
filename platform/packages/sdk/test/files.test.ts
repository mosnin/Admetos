import { afterEach, describe, expect, it, vi } from "vitest";
import { filesClient, filesUrl, pickFile,pickFiles,pickFolder } from "../src/files.js";

const origin = "https://app.admetos.org";
const input = { app: "pages", workspace: "org_a" };
const id = "fil_aaaaaaaaaaaaaaaa";
const file = { id, urn: "urn:admetos:drive:file:" + id, versionId: "ver_bbbbbbbbbbbbbbbb", mediaType: "text/plain", bytes: 42, name: "Notes.txt" };

function windowFixture() {
  const popup = {
    closed: false,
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
