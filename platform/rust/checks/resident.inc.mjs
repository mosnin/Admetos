// Private controller for the isolated conformance example. Only an
// ephemeral test credential passes over stdin. No grants arrive in RPCs.
  const http = process.env.TEST_HTTP === "yes";
  const child = spawn("/agent-check", http ? ["--http"] : [], {stdio:["pipe","pipe","inherit"], timeout:60_000});
  const done = once(child,"close");
  const lines = createInterface({input:child.stdout, crlfDelay:Infinity})[Symbol.asyncIterator]();
  async function response() {
    const record = await lines.next();
    assert.equal(record.done,false);
    return JSON.parse(record.value);
  }
  child.stdin.write(JSON.stringify({keys:issuer.publicJwks, attempt:key ?? null, modern:!!mcp, now:Math.floor(Date.now()/1000)})+"\n");
  child.stdin.write(productToken+"\n");
  assert.deepEqual(await response(),{ready:true});
  let initialized = false;
  let revision;
  async function deliver(frame, request) {
    let packet=frame;
    if (http) {
      const {pathname,search} = new URL(request.url);
      const head=new Headers(request.headers);
      head.delete("authorization");
      if (!mcp && revision) head.set("mcp-protocol-version",revision);
      packet={method:request.method,path:pathname+search,headers:[...head.entries()],body:JSON.stringify(frame)};
    }
    child.stdin.write(JSON.stringify(packet)+"\n");
    const answer = await response();
    counters.reads = answer.reads;
    if (http) {
      assert.equal(answer.status,frame.id===undefined ? 202 : 200);
      const headers=new Headers(answer.headers);
      assert.equal(headers.get("cache-control"),"no-store");
      assert.equal(headers.get("x-content-type-options"),"nosniff");
      if (answer.status===202) {
        assert.equal(answer.body,"");
        return null;
      }
      assert.equal(headers.get("content-type"),"application/json");
      return JSON.parse(answer.body);
    }
    return answer.response;
  }
  const endpoint = {
    async fetch(request) {
      assert.equal(request.url,jobs.manifest.mcp.url);
      assert.equal(request.headers.get("authorization"),"Bearer "+productToken);
      const frame=await request.json();
      if (mcp) assert.equal(mcp.inspect(frame,request.headers).kind,"accept");
      const reply = await deliver(frame,request);
      if (frame.method==="initialize") {
        assert(!initialized);
        initialized = true;
        revision=reply.result.protocolVersion;
        assert.equal(await deliver({jsonrpc:"2.0",method:"notifications/initialized"},request),null);
      }
      assert.equal(reply.id,frame.id);
      return Response.json(reply);
    },
  };
