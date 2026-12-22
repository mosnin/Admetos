import { Buffer } from "node:buffer";
import {shell} from "./dashboard.js";
import {esc} from "./pages.js";
import {button, input, panel, primaryLink, row, rows, view} from "./ui.js";

type Page = {id:string; title:string; space:string; parent:string|null; version:number; updated:string; url:string; body:string};
type Entry = Pick<Page,"id"|"title"|"space"|"version"|"updated"|"parent">;
type Space = {space:string; pages:number; updated:string};
type Checkpoint = {id:string; title:string; body:string; updated:string; page:string};
type Value = string|number;
const scope="organization=? AND subject=? AND revision=?";
export async function openLibrary(db:D1Database,org:string,user:string){
 const rev=await db.prepare("SELECT revision FROM poggle_library WHERE organization=? AND subject=?").bind(org,user).first<string>("revision");
 if(!rev)return null;
 const query=(sql:string,...values:Value[])=>db.prepare(sql).bind(org,user,rev,...values);
 const spaces=async()=> (await query("SELECT space,count(*) pages,max(updated) updated FROM poggle_pages WHERE "+scope+" AND id!='start' GROUP BY space ORDER BY space COLLATE NOCASE").all<Space>()).results;
 const page=async(id:string)=>query("SELECT id,title,space,parent,version,updated,url,body FROM poggle_pages WHERE "+scope+" AND id=?",id).first<Page>();
 const list=async(space:string,q:string,offset=0,limit=50)=>{
  const args:Value[]=[];
  let sql="SELECT id,title,space,parent,version,updated FROM poggle_pages WHERE "+scope+" AND id!='start'";
  if(space){sql+=" AND space=?";args.push(space)}
  if(q){sql+=" AND (instr(lower(title),lower(?)) OR instr(lower(body),lower(?)) OR instr(lower(space),lower(?)))";args.push(q,q,q)}
  sql+=" ORDER BY (parent IS NULL) DESC,updated DESC,id LIMIT ? OFFSET ?";
  return (await query(sql,...args,limit,offset).all<Entry>()).results;
 };
 const archive=async()=>{
  const data=(await query("SELECT part,data FROM poggle_archives WHERE "+scope+" ORDER BY part").all<{part:number;data:string}>()).results;
  if(!data.length||data.some((d,i)=>i!==d.part))throw Error("Archive incomplete");
  const bytes=new Uint8Array(Buffer.from(data.map(d=>d.data).join(""),"base64"));
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
  if(digest!==rev)throw Error("Archive unavailable");
  return new Response(bytes,{headers:{"content-type":"application/zip","content-disposition":'attachment; filename="PoggleBuilds.zip"',"cache-control":"private, no-store","x-content-type-options":"nosniff"}});
 };
 const recent=async(id="")=>(await db.prepare("SELECT id,page,title,body,updated FROM poggle_checkpoints WHERE organization=? AND subject=? AND (?='' OR page=?) ORDER BY updated DESC,id LIMIT 12").bind(org,user,id,id).all<Checkpoint>()).results;
 const save=async(id:string,pageId:string,title:string,body:string)=>{
  if(!/^[a-zA-Z0-9_:.]{8,100}$/.test(id)||!title.trim()||title.length>150||!body.trim()||body.length>6000||!await page(pageId))throw Error("Invalid checkpoint");
  const r=await db.prepare("INSERT INTO poggle_checkpoints(organization,subject,id,page,title,body,updated) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING").bind(org,user,id,pageId,title,body,new Date().toISOString()).run();
  const old=await db.prepare("SELECT id,page,title,body,updated FROM poggle_checkpoints WHERE organization=? AND subject=? AND id=?").bind(org,user,id).first<Checkpoint>();
  if(!old||old.page!==pageId||old.title!==title||old.body!==body)throw Error("Conflicting checkpoint");
  return {id,created:r.meta.changes===1,updated:old.updated};
 };
 return {rev,spaces,page,list,archive,recent,save};
}
export type Library=NonNullable<Awaited<ReturnType<typeof openLibrary>>>;
const core=["Admetos","Poggle","Admetos | MCP and Plugins","Admetos Infrastructure · Remaining Work","Admetos Observability","Autonomous Fleets | Admetos","Portfolio Command"];
const group=(space:string)=>core.includes(space)?"Platform":space==="Pro"||space.endsWith(" Pro")||space==="Shark"?"Pro":"Products";
const path="/dashboard/products/poggle";
export async function libraryView(lib:Library,org:string,params:URLSearchParams){
 const home=path+"?org="+encodeURIComponent(org),base=home+"&view=context", opts={owner:true,current:"products",org};
 const space=(params.get("space")||"").slice(0,160),q=(params.get("q")||"").trim().slice(0,100),id=params.get("page");
 const target=(name:string)=>base+"&space="+encodeURIComponent(name);
 const link=(id:string)=>base+"&page="+encodeURIComponent(id);
 const checkpoints=(items:Checkpoint[])=>items.length?panel({id:"recent",label:"Latest checkpoints",bodyHtml:rows(items.map(i=>row({title:i.title,href:link(i.page),metaHtml:[esc(i.updated.slice(0,10)),esc(i.body)]})).join(""))}):"";
 if(id){
  const p=await lib.page(id);
  if(!p)return shell("Poggle","Page unavailable",{...opts,status:404});
  const source=/^https:\/\/chatgpt\.com\/space\/page_[a-z0-9]+$/.test(p.url)?primaryLink("Original page",p.url):"";
  const others=await lib.list(p.space,"",0,150);
  const related=others.filter(x=>x.id===p.parent||x.parent===id);
  const body=p.body.split("\n").map(s=>s.trim()).filter(Boolean).map(s=>/^#{1,5} /.test(s)?"<h3>"+esc(s.replace(/^#+ /,""))+"</h3>":"<p dir='auto'>"+esc(s)+"</p>").join("");
  return shell("Poggle",view({title:p.title,answer:p.space+" · Revision "+p.version+" · "+p.updated.slice(0,10),back:id==="start"?{label:"All Spaces",href:base}:{label:p.space,href:target(p.space)},wide:true,stack:true,actionHtml:source,
   bodyHtml:checkpoints(await lib.recent(id))+(related.length?panel({id:"related",label:"Related pages",bodyHtml:rows(related.map(x=>row({title:x.title,href:link(x.id)})).join(""))}):"")+
    '<article class="ui-card rounded-surface poggle-body">'+body+'</article>'}),opts);
 }
 const all=await lib.spaces(),count=all.reduce((s,p)=>s+p.pages,0);
 const form='<form method="get" action="'+path+'" class="ui-form-row" role="search"><input type="hidden" name="view" value="context"><input type="hidden" name="org" value="'+esc(org)+'"><input type="hidden" name="space" value="'+esc(space)+'">'+input({id:"q",label:"Search",attrs:'type="search" name="q" maxlength="100" placeholder="Find a plan, decision or result" value="'+esc(q)+'"'})+button("Search")+'</form>';
 let content="";
 if(q||space){
  const offset=Math.max(0,Math.min(100000,Number.parseInt(params.get("offset")||"0",10)||0));
  const items=await lib.list(space,q,offset,51);
  content=panel({id:"pages",label:q?"Search results":"Pages",bodyHtml:rows(items.slice(0,50).map(x=>row({title:x.title,href:link(x.id),metaHtml:[esc(x.space),x.parent?"Revision "+x.version:"Overview",esc(x.updated.slice(0,10))]})).join("")||row({title:"No matching pages"}))});
  if(items.length>50)content+=primaryLink("Next pages",target(space)+"&q="+encodeURIComponent(q)+"&offset="+(offset+50));
 }else{
  content=panel({id:"start",label:"Continue work",bodyHtml:rows(row({title:"Start here",href:link("start"),metaHtml:["Guide to the collection"]})+row({title:"Build summaries",href:home+"&view=briefs",metaHtml:["Earlier review and next steps"]})+row({title:"Connect an AI client",metaHtml:["https://admetos.si/mcp","Choose your personal workspace when signing in"]}))})+checkpoints(await lib.recent());
  for(const name of ["Platform","Products","Pro"]){
   const groupItems=all.filter(x=>group(x.space)===name);
   if(groupItems.length)content+=panel({id:name.toLowerCase(),label:name,note:String(groupItems.length),bodyHtml:rows(groupItems.map(x=>row({title:x.space,href:target(x.space),metaHtml:[x.pages+" pages",esc(x.updated.slice(0,10))]})).join(""))});
  }
 }
 return shell("Poggle",view({title:space||"Build context",answer:space?String(all.find(s=>s.space===space)?.pages??0)+" pages":all.length+" Spaces · "+count+" pages · Private snapshot",stack:true,wide:true,back:space||q?{label:"All Spaces",href:base}:{label:"Poggle",href:home},actionHtml:primaryLink("Download box",home+"&view=export"),bodyHtml:'<div class="ui-card rounded-surface">'+form+'</div>'+content}),opts);
}
