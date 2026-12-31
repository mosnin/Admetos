// Only local Workers with synthetic actors. Queue and HTTP replies may be withheld.
// auth, clock, timers, directory and DNS are fixtures. All SQL runs on real local D1.
import assert from "node:assert/strict";

export const deliveryWorker=String.raw`
import { createApp } from "./src/app.ts";
import { handleQueue } from "./src/queue.ts";
import { tickBackpressure } from "./src/backpressure.ts";
import { importSecretKey } from "./src/secrets.ts";
import { memoryProvider } from "@admetos/sdk/realtime";
// Keep the test Worker's diagnostic stream separate from the JSON report.
console.log=console.warn.bind(console);
export default {async fetch(request,env) {
  const sent=[], completed=[];
  const control=request.headers.get("test-loss");
  const org=request.headers.get("test-org");
  const now=()=>Number(request.headers.get("test-clock"));
  const queue={
    async send(m){sent.push(m);},
    async sendBatch(ms){
      if(control==="reject") throw Error("test queue refused batch");
      sent.push(...ms.map(x=>x.body));
      if(control==="queue") throw Error("test queue accepted batch and lost reply");
    },
  };
  const publisher="notes", reader="field-notes";
  const installation={id:"inst_"+org,generation:1};
  const deps={
    db:env.DB, queue, now, inflightLimits:{[org]:1}, realtime:memoryProvider(),
    async secretKey(){
      if(control==="seal") await env.GATE.fetch("https://barrier.example.org");
      return importSecretKey(btoa("fixture-".repeat(4)));
    },
    quietTimers:{
      async arm() {
        if(control==="arm") await env.GATE.fetch("https://barrier.example.org");
      },
      async disarm() {},
    },
    resolve:async()=>["93.184.216.34"],
    async fetch(url,init) {
      if(url!=="https://notes.example.org/events") throw Error("not the test endpoint");
      const res=await env.RECEIVER.fetch(url,init);
      if(control==="http") throw Error("test HTTP response lost");
      return res;
    },
    installations:{async grant(workspace,app) {
      if(workspace!==org) throw Error("workspace mismatch");
      if(app===reader && control==="removed") return null;
      if(app===reader && control==="narrow") return {installation,scopes:["events:subscribe"],subscribes:["com.admetos.notes.note.reviewed"]};
      return app===reader ? {installation:control==="reinstall"?{...installation,generation:2}:installation,scopes:["events:subscribe"],subscribes:["com.admetos.notes.note.*","com.admetos.events.subscription.quiet"]} :
        app===publisher ? {scopes:["events:publish"],subscribes:[]} : null;
    }},
    async verify(token) {
      if(!["test-reader","test-person","test-delegate"].includes(token)) throw Error("fixture only");
      const reading=token==="test-reader",app=reading?reader:publisher;
      return {app,sub:reading?reader:"usr_example1",client_id:app,aud:"urn:admetos:events",
        scope:reading?"events:subscribe":"events:publish",
        org:{id:org,name:"Samples",slug:"samples",role:reading?"app":"member",...(reading && {installation})},
        ...(token==="test-delegate" && {act:{sub:"agt_reviewer1"}})};
    },
  };
  const path=new URL(request.url).pathname;
  if(path==="/test-step"){
    const {body,attempts}=await request.json();
    await handleQueue({messages:[{body,attempts,ack(){completed.push("ack");},retry(o){completed.push(o.delaySeconds);}}]},deps);
    return Response.json({sent,completed});
  }
  if(path==="/test-tick"){
    const tick=await tickBackpressure(env.DB,queue,now(),()=>1);
    return Response.json({sent,tick});
  }
  const reply=await createApp(deps).fetch(request,env);
  return Response.json({sent,status:reply.status,cache:reply.headers.get("cache-control"),text:await reply.text()});
}};
`;

export function deliveryClient({mf,origin,now,eventsClient,createEvent,eventId,subject,human}){
  async function local(org,path,init={},loss=""){
    const headers=new Headers(init.headers);
    headers.set("test-loss",loss);
    headers.set("test-org",org);
    if(!headers.has("test-clock")) headers.set("test-clock",String(now));
    const reply=await mf.dispatchFetch(origin+path,{...init,headers});
    assert.equal(reply.status,200,"Worker adapter");
    return reply.json();
  }
  async function api(org,method,path,expected,data,loss=""){
    const reply=await local(org,"/v1/"+path,{method,headers:{"content-type":"application/json",authorization:"Bearer test-reader"},
      ...(data!==undefined && {body:JSON.stringify(data)})},loss);
    assert.equal(reply.status,expected,"Events "+path);
    return {body:reply.text?JSON.parse(reply.text):null,sent:reply.sent,cache:reply.cache};
  }
  async function offer(event){
    let list;
    const client=eventsClient({baseUrl:origin,token:event.actortype==="agent"?"test-delegate":"test-person",
      fetch:async(url,init)=>{
        assert.equal(url,origin+"/v1/events");
        const res=await local(event.orgid,"/v1/events",init);
        list=res.sent;
        return new Response(res.text,{status:res.status});
      }});
    assert.deepEqual((await client.publish(event)).accepted,[event.id]);
    assert.deepEqual(list,[{kind:"fanout",orgid:event.orgid,id:event.id}]);
    return list[0];
  }
  async function step(body,attempts=1,loss="",settled="ack"){
    const result=await local(body.orgid,"/test-step",{method:"POST",body:JSON.stringify({body,attempts})},loss);
    assert.deepEqual(result.completed,[settled]);
    return result.sent;
  }
  const one=list=>{
    assert.equal(list.length,1);
    const item=list[0];
    assert(item.kind==="deliver" && item.claim && !item.probe && !item.final);
    return item;
  };
  const userEvent=orgid=>createEvent({orgid,id:eventId,subject,time:new Date(now).toISOString(),
    source:"adm://notes",type:"com.admetos.notes.note.created",actortype:"user",actorid:human,data:{title:"First observation"}});

  return {local,api,offer,step,one,userEvent};
}
