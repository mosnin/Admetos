  // Substituted locally in one platform test only. The controller pins
  // enrollment before any downstream requests. No claims from the HTTP
  // headers, tool arguments or model can choose the trust configuration.
  let saves = 0, drops = 0, frames = 0;
  const channels = new Map<string, { id: number; protocol: string }>();
  const writer = spawn("/gateway-check", [], { cwd: "/tmp", timeout: 65_000, env: {} });
  const closed = new Promise<number | null>((resolve) => {
    writer.once("error", () => resolve(null));
    writer.once("exit", resolve);
  });
  writer.stdin.on("error", () => writer.kill());
  writer.stderr.on("data", (data: Buffer) => {
    const message = data.toString().trim();
    if (/^Private gateway check stopped \([A-Za-z]+\)\.$/.test(message)) console.info(message);
  });
  const reader = createInterface({ input: writer.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let tail: Promise<void> = Promise.resolve();
  async function exchange(message: unknown) {
    const result = tail.then(async () => {
      const frame = JSON.stringify(message);
      if (Buffer.byteLength(frame) > 524_288 || !writer.stdin.writable) throw new Error("Private frame refused");
      writer.stdin.write(frame + "\n");
      const answer = await reader.next();
      if (answer.done || Buffer.byteLength(answer.value) > 524_288) throw new Error("Writer closed");
      return JSON.parse(answer.value);
    });
    tail = result.then(() => undefined, () => { writer.kill(); });
    return result;
  }

  async function startNative(keys: unknown) {
    const now = Date.now();
    expect(installation).toMatchObject({ appId: "field-notes", generation: 1, status: "active" });
    const snapshot = {
      snapshotVersion: 1, appId: installation.appId, orgId, observedAt: now, expiresAt: now + 60_000,
      installation: {
        accountsId: installation.id, accountsGeneration: installation.generation,
        grant: { installationId: "local_test", revision: 1 }, scopes: installation.scopes,
        status: installation.status, validFrom: Math.floor(installation.updatedAt.getTime() / 1000),
      },
    };
    const ready = await exchange({
      client:product.clientId,secret:product.clientSecret,
      keys, snapshot, issuer: ISSUER, agent: agentId, govern: w.governId, path: "/tmp/field-notes.db",
    });
    expect(ready.ready).toBe(true);
    w.appsByHost[new URL(notes.manifest.mcp.url).host] = async (request) => {
      const bearer = request.headers.get("authorization") ?? "";
      if (request.url !== notes.manifest.mcp.url || request.method !== "POST" ||
          request.headers.get("content-type") !== "application/json" || request.headers.has("cookie") ||
          !/^Bearer [A-Za-z0-9._-]{1,16384}$/.test(bearer) || request.signal.aborted) {
        throw new Error("Private transport refused");
      }
      const body = await request.text();
      const rpc = JSON.parse(body);
      const open = rpc.method === "initialize";
      const existing = request.headers.get("mcp-session-id");
      if (open && (existing !== null || channels.size >= 32)) throw new Error("Unexpected session");
      const handle = existing ?? crypto.randomUUID();
      const slot = open ? { id: channels.size + 1, protocol: rpc.params.protocolVersion } : channels.get(handle);
      if (!slot || (!open && request.headers.get("mcp-protocol-version") !== slot.protocol)) {
        throw new Error("Session or protocol changed");
      }
      if (rpc.params?.name === "save") saves++;
      frames++;
      const { reply } = await exchange({ open, channel: slot.id, token: bearer.slice(7), body });
      if (request.signal.aborted) throw new Error("Deadline passed");
      if (open) {
        if (reply?.result?.protocolVersion !== slot.protocol) throw new Error("Unexpected protocol");
        channels.set(handle, slot);
      }
      if (rpc.method === "notifications/initialized" && reply === null) return new Response(null, { status: 202 });
      if (!reply || reply.id !== rpc.id || reply.jsonrpc !== "2.0") throw new Error("Invalid reply");
      return Response.json(reply, { headers: open ? { "mcp-session-id": handle } : {} });
    };
  }
  async function verifyPublication() {
    // Each frame operates on a newly opened connection. The directory stays
    // installed in this fixture. All traffic stays in this world.
    let offset = 0;
    const tick = () => Date.now() + offset;
    const versions:number[] = [];
    const sent = new Map<string,string>();
    const reserved = new Set<string>();
    const counts = { mints:0, posts:0, accepted:0, retry:0, fanouts:0 };
    async function drain(loseAck = false) {
      const token = await exchange({ op:"recover", at:tick() });
      if (token === null) return false;
      const ask = async (req:any, isAccount:boolean) => {
        const service = isAccount ? "accounts" : "events";
        const origin = isAccount ? ISSUER : "https://events.test";
        expect(req.service).toBe(service);
        expect(req.path).toBe(isAccount ? "/oauth2/token" : "/v1/events");
        expect(req.traceparent).toMatch(/^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
        expect(reserved.has(req.traceparent)).toBe(false);
        reserved.add(req.traceparent);
        const ms = req.deadline - tick();
        if (!(ms > 0 && ms <= 10_000)) throw new Error("Expired publication.");
        const fetch = isAccount ? w.accountsFetch : w.busFetch;
        const res = await fetch(origin+req.path, {
          method:"POST", credentials:"omit", redirect:"error", signal:AbortSignal.timeout(ms),
          headers:{"content-type":req.contentType,accept:"application/json",
                   authorization:req.authorization,traceparent:req.traceparent},
          body:req.body,
        });
        if (res.status !== 200) {
          console.info("Gateway check transport " + service + " " + res.status);
          throw new Error("Publication stopped.");
        }
        const body = await res.text();
        if (Buffer.byteLength(body) > 65_536) throw new Error("Oversize response.");
        return { status:res.status,body };
      };
      const form = Object.fromEntries(new URLSearchParams(token.body));
      expect(form).toEqual({grant_type:"client_credentials",org:orgId,
        scope:"events:publish",resource:"urn:admetos:events"});
      const issued = await ask(token,true);
      counts.mints++;
      const post = await exchange({ op:"accounts", at:tick(), response:issued });
      if (!post) {
        console.info("Gateway check transport stopped before Events");
        throw new Error("No current permission.");
      }
      expect(post.traceparent.slice(0,35)).toBe(token.traceparent.slice(0,35));
      const {events} = JSON.parse(post.body);
      expect(events).toHaveLength(1);
      const [e] = events;
      expect(e).toMatchObject({ orgid:orgId, actorid:notes.manifest.id, actortype:"system",
        subject:"urn:admetos:field-notes:note:bridge",data:{agentId},idempotencykey:"sdk."+e.id });
      if (sent.has(e.id)) {
        expect(post.body === sent.get(e.id)).toBe(true);
        counts.retry++;
      } else {
        versions.push(e.data.version);
        sent.set(e.id,post.body);
      }
      const published = await ask(post,false);
      expect(JSON.parse(published.body).accepted).toEqual([e.id]);
      counts.posts++;
      expect(await exchange({op:"events",at:tick(),response:loseAck ? null : published})).toBeNull();
      return true;
    }
    expect(await drain(true)).toBe(true);
    expect(await drain()).toBe(true);
    expect(await drain()).toBe(false);
    expect([...versions].sort()).toEqual([1,2]);
    offset = 30_001;
    expect(await drain()).toBe(true);
    expect(await drain()).toBe(false);
    counts.accepted = sent.size;
    for (const id of sent.keys()) {
      const queued = w.queued.filter(q => q.kind === "fanout" && q.orgid === orgId && q.id === id);
      expect(queued).toHaveLength(1);
      counts.fanouts += queued.length;
    }
    expect(counts).toEqual({ mints:3, posts:3, accepted:2, retry:1, fanouts:2 });
    expect(await exchange({op:"done",at:tick()})).toEqual({remaining:0,dead:0});
    return counts;
  }
  async function finishNative() {
    const seen = await exchange({ finish: true });
    const publication = await verifyPublication();
    writer.stdin.end();
    expect(await closed).toBe(0);
    expect(seen).toMatchObject({ frames, sessions: channels.size, outbox: 2 });
    expect(seen.exchanges).toBeGreaterThan(0);
    expect(seen.exchanges).toBeLessThanOrEqual(channels.size);
    console.info("Gateway check complete " + JSON.stringify({ ...seen, saves, drops, publication }));
  }
  async function stopNative() {
    if (writer.exitCode === null) writer.kill();
    await closed;
  }
