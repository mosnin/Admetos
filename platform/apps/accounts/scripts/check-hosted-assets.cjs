// Smoke test the built Worker in workerd without any static asset binding.
// Run from apps/accounts after build-feedback.mjs --worker <bundle>.
const {Miniflare} = require(process.env.PILOT_MINIFLARE || "miniflare");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const {resolve} = require("node:path");
const {randomBytes} = require("node:crypto");
async function check(){
  const root=resolve(__dirname,"../public");
  assert(process.argv[2],"Pass a built Accounts module");
  const runtime=new Miniflare({
    modules:[{type:"ESModule",path:"accounts.mjs",contents:fs.readFileSync(process.argv[2],"utf8")}],
    compatibilityDate:"2026-12-01",compatibilityFlags:["nodejs_compat","fetch_redirect_error"],
    d1Databases:["DB"],bindings:{ISSUER:"https://example.test",BETTER_AUTH_SECRET:randomBytes(32).toString("hex")}
  });
  const mime={woff2:"font/woff2",png:"image/png",css:"text/css",js:"text/javascript"};
  try{
    const required=["base.css","auth.css","console.css","auth.js","squircles.js","tabs.js","fonts/inter-latin-opsz.woff2","floor.js","floor.css","navigation.css","signup-wave.js","progressive-blur.css","feedback.css","feedback.js"].map(k=>"/assets/"+k);
    required.push("/brand-mark-96.png");
    for(const path of required){
      const url="https://example.test"+path+"?v=check";
      const response=await runtime.dispatchFetch(url);
      assert.equal(response.status,200,path);
      assert.equal(response.headers.get("content-type").split(";")[0],mime[path.split(".").at(-1)],path);
      const bytes=Buffer.from(await response.arrayBuffer());
      assert(bytes.length>0,path);
      const local=resolve(root,path.slice(1));
      if(fs.existsSync(local))assert.deepEqual(bytes,fs.readFileSync(local),path);
      const head=await runtime.dispatchFetch(url,{method:"HEAD"});
      assert.equal(head.status,200,path);
      assert.equal((await head.arrayBuffer()).byteLength,0,path);
    }
    console.log("Verified all",required.length,"public assets without a static binding");
  }finally{await runtime.dispose()}
}
check().catch(err=>{console.error(err);process.exitCode=1});
