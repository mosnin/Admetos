import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scaffoldMcp } from "../../packages/conformance/src/scaffold.js";
import { createReadNetwork } from "./mcp-read-network.js";

it.skipIf(process.env.MCP_WORKER_STARTER !== "1")(
  "compiles a generated private product and shares D1 ticket, grant and ACL decisions across three isolates", async () => {
    const { startWorkerExample } = await import("../workerd/starter.mjs");
    const root = await mkdtemp(join(tmpdir(), "admetos-worker-pilot-"));
    const network = await createReadNetwork();
    const { identity } = network;
    try {
      const slug = "notebooks";
      const name = slug + "_get_record";
      const origin = "https://notebooks.example.org";
      await scaffoldMcp(slug, origin, join(root, "service"), { workerIssuer: identity.issuer });
      const example = await startWorkerExample(root, identity.issuer, network.publicKeys);
      const { db, send, catalog } = example;
      try {
        const run = (sql: string, ...values: (string | number | null)[]) => {
          const q = db.prepare(sql);
          return (values.length ? q.bind(...values) : q).run();
        };
        const spent = () => db.prepare("select count(*) n from admetos_mcp_read_redemptions").first<number>("n");
        let turn = 0, attempts = 0;
        const winners: number[] = [];
        const again: Request[] = [];
        const response = async (reply: Response) => {
          expect(reply.status).toBe(200);
          expect(reply.headers.get("cache-control")).toBe("no-store");
          const body = await reply.clone().json() as { result: { isError?: boolean; structuredContent?: unknown } };
          return body.result;
        };
        await network.add(catalog, { async fetch(request) {
          if (request.headers.get("mcp-method") === "tools/list") return send(turn++ % 2 ? 1 : 0, request);
          attempts++;
          const body = await request.arrayBuffer();
          const copy = () => new Request(request.url, { method: request.method, headers: request.headers, body });
          again.push(copy());
          const copies = await Promise.all([send(0, copy()), send(1, copy())]);
          const replies = await Promise.all(copies.map(response));
          const winner = replies.findIndex(row => row.isError !== true);
          winners.push(replies.filter(row => !row.isError).length);
          for (const row of replies) {
            if (row.isError) {
              expect(row.structuredContent).toBeUndefined();
              expect(JSON.stringify(row)).not.toMatch(/private title|other tenant/i);
            }
          }
          return copies[winner === -1 ? 0 : winner]!;
        } });
        const args = { id: "visible" };
        const key = await network.issue([{ name, scopes: ["context:read"] }], {
          readInputs: JSON.stringify({ [name]: args }), readGrantLimit: "5",
        });
        const api = key.replica("credential");
        const prepare = () => api.prepareReads({ ...key.auth(), names: [name] });
        const no = async () => expect(await prepare()).toMatchObject({ complete: false, reads: [{ name, state: "unavailable" }] });
        await no();
        expect(attempts).toBe(0);
        const version = identity.membershipVersion;
        for (const i of [0, 1]) {
          const org = i ? "org_unrelated" : identity.orgId;
          const workspace = "local-" + i;
          await run("insert into workspace_links values (?,?,?,?)", identity.issuer, slug, org, workspace);
          await run("insert into actor_links values (?,'person',?,'actor-1')", workspace, identity.subject);
          await run(`insert into local_links (grant_id,issuer,app_id,org_id,kind,subject,client_id,workspace_id,
            actor_id,role,membership_version,active,get_record) values (?,?,?,?,'person',?,?,?,'actor-1','member',?,?,1)`,
            "link-" + i, identity.issuer, slug, org, identity.subject, identity.clientId, workspace, version, i);
          await run("insert into records values (?,'visible',?)", workspace, i ? "Other tenant" : "Private title");
          await run("insert into record_access values (?,?,'visible',0)", "link-" + i, workspace);
        }
        await no();
        await run("update local_links set active=1,revision=revision+1 where grant_id='link-0'");
        const prepared = await prepare();
        expect(prepared.complete).toBe(true);
        const read = () => api.readPrepared({ ...key.auth(), prepared, reads: [{ name, arguments: args }] });
        const ok = async () => expect(await read()).toMatchObject({
          complete: true, outcomes: [{ name, state: "success", result: { structuredContent: { title: "Private title" } } }],
        });
        const refused = async () => {
          const result = await read();
          expect(result).toMatchObject({ complete: false, outcomes: [{ name, state: "tool_error" }] });
          expect(JSON.stringify(result)).not.toMatch(/private title|other tenant/i);
        };
        await ok();
        expect(await spent()).toBe(1);
        const replay = async (index: number) => {
          const rejected = await response(await send(2, again[index]!));
          expect(rejected.isError).toBe(true);
          expect(rejected.structuredContent).toBeUndefined();
        };
        await replay(0);
        await run("delete from record_access where grant_id='link-0'");
        await refused();
        expect(await spent()).toBe(1);
        await run("insert into record_access values ('link-0','local-0','visible',0)");
        // Test-only withdrawal inside the committed redemption. The final
        // primary read must see the change even if authorization succeeded.
        await run(`create trigger fixture_loss after insert on admetos_mcp_read_redemptions begin
          update local_links set active=0, revision=revision+1 where grant_id='link-0';
        end`);
        await refused();
        expect(await spent()).toBe(2);
        await no();
        expect(key.used()).toBe(3);
        await run("drop trigger fixture_loss");
        await run("update local_links set active=1,revision=revision+1 where grant_id='link-0'");
        await replay(2);
        await ok();
        expect(await spent()).toBe(3);
        expect(winners).toEqual([1, 0, 0, 1]);
        expect(key.used()).toBe(4);
        await run("update local_links set membership_version=?,revision=revision+1 where grant_id='link-0'", (version ?? 0) + 1);
        await no();
        await key.revoke();
        await expect(prepare()).rejects.toThrow(/401/);
        expect(network.calls).toHaveLength(4);
        expect(key.policy.requests).toHaveLength(4);
        expect(attempts).toBe(4);
        expect(example.rejected()).toBe(0);
        expect(example.keyRequests).toEqual([1, 1, 1]);
        console.log("MCP_WORKER_STARTER " + JSON.stringify({
          isolates: 3, issued: attempts, redemptions: await spent(), winners, stopped: 2,
          lookups: example.keyRequests, live: false, approved: false,
        }));
      } finally { await example.close(); }
    } finally {
      network.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000,
);
