import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { expect, it } from "vitest";
import {
  MCP_ACCESS_KEY_CLIENT, MCP_CALL_TTL_SECONDS, MCP_STATELESS_VERSION, RECEIPT_ID_HEADER,
  mcpFixedReadProof, mcpPermit,
} from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { statelessParams } from "@admetos/sdk/mcp-wire";
import { scaffoldMcp } from "../../packages/conformance/src/scaffold.js";

const issuer = "https://accounts.example.invalid";
const id = "notebooks";
const origin = "https://notebooks.example.invalid";
const cohorts = 6, warmup = 2, samples = 8;
const roles = ["member", "admin"] as const;
const records = ["visible", "hidden", "restricted"] as const;
type Mode = "separate" | "combined";
type Pair = { cohort: number; kind: typeof roles[number]; task: typeof records[number]; order: Mode;
  separate: number; combined: number };
const label = (n: number) => "Title " + n;
const tenant = (n: number) => "org_trial100" + n;
const actor = "usr_test0001";

async function populate(db: D1Database) {
  const statements = [];
  for (let i = 0; i < cohorts; i++) {
    const workspace = "local-" + i;
    const grant = "grant-" + i;
    statements.push(
      db.prepare("insert into workspace_links values (?,?,?,?)").bind(issuer, id, tenant(i), workspace),
      db.prepare("insert into actor_links values (?,'person',?,'actor-1')").bind(workspace, actor),
      db.prepare(`insert into local_links (grant_id,issuer,app_id,org_id,kind,subject,client_id,workspace_id,
        actor_id,role,active,get_record) values (?,?,?,?,'person',?,?,?,'actor-1','owner',1,1)`)
        .bind(grant, issuer, id, tenant(i), actor, MCP_ACCESS_KEY_CLIENT, workspace),
    );
    for (const task of records) {
      statements.push(db.prepare("insert into records values (?,?,?)").bind(workspace, task, label(i)));
      if (task !== "hidden") statements.push(db.prepare("insert into record_access values (?,?,?,?)")
        .bind(grant, workspace, task, Number(task === "restricted")));
    }
  }
  await db.batch(statements);
}

it.skipIf(process.env.MCP_RECORD_TRIALS !== "1")(
  "compares independently compiled and migrated reads with two roles and three record policies", async () => {
    const { startWorkerExample } = await import("../workerd/starter.mjs");
    const root = await mkdtemp(join(tmpdir(), "mcp-record-"));
    const observations: Pair[] = [];
    try {
      await scaffoldMcp(id, origin, join(root, "service"), { workerIssuer: issuer });
      const { privateKey, publicKey } = await generateKeyPair("ES256");
      const header = { alg: "ES256", typ: "at+jwt", kid: "local-record" };
      const keys = { keys: [{ ...await exportJWK(publicKey), alg: header.alg, kid: header.kid, use: "sig" }] };
      const stack = await startWorkerExample(root, issuer, keys, true);
      try {
        const { db, reference, catalog } = stack;
        if (!reference) throw Error("Missing reference database");
        await populate(db);
        await populate(reference);
        const { url, tools, protocolVersion } = catalog.mcp;
        const name = "get_record";
        expect(tools).toMatchObject([{ name, readTicket: "fixed-single-use" }]);
        const tool = tools[0]!;
        const scopes = tool.access!.scopes;
        const measure = async (cohort: number, kind: Pair["kind"], task: Pair["task"], order: Mode) => {
          const args = { id: task };
          const params = statelessParams({ name, arguments: args });
          const method = "tools/call";
          const receipt = crypto.randomUUID();
          const fixedInput = await mcpFixedReadProof(crypto.randomUUID(), id, name, args);
          if (!fixedInput) throw Error("Expected a fixed argument binding");
          const permit = await mcpPermit({ id, mcp: url, protocolVersion, tools, scopes }, { params, receipt, fixedInput });
          const token = await new SignJWT({
            client_id: MCP_ACCESS_KEY_CLIENT, scope: scopes.join(" "),
            org: { id: tenant(cohort), role: kind, name: "Trial", slug: "trial-" + cohort },
            admetos_mcp: { ...permit, singleUse: true },
          }).setProtectedHeader(header).setIssuer(issuer).setSubject(actor).setAudience(appAudience(id))
            .setJti(crypto.randomUUID().replaceAll("-", "")).setIssuedAt().setExpirationTime(MCP_CALL_TTL_SECONDS + "s").sign(privateKey);
          const expected = task === "visible" || (task === "restricted" && kind === "admin");
          const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
          const pair: Pair = { cohort, kind, task, order, separate: 0, combined: 0 };
          const sides: Mode[] = order === "combined" ? ["combined", "separate"] : ["separate", "combined"];
          const replies = [];
          for (const side of sides) {
            const request = new Request(url, {
              method: "POST", body, headers: { "content-type": "application/json", authorization: "Bearer " + token,
                "mcp-method": method, "mcp-protocol-version": MCP_STATELESS_VERSION, "mcp-name": name, [RECEIPT_ID_HEADER]: receipt },
            });
            const start = performance.now();
            const response = await stack.send(side === "combined" ? 0 : 1, request);
            pair[side] = Math.round((performance.now() - start) * 1000);
            expect(response.status).toBe(200);
            const { result } = await response.json() as { result: { isError?: boolean; structuredContent?: unknown } };
            if (expected) expect(result.structuredContent).toEqual({ title: label(cohort) });
            else {
              expect(result.isError).toBe(true);
              expect(JSON.stringify(result)).not.toContain("Title");
            }
            replies.push(result);
          }
          expect(replies[0]).toEqual(replies[1]);
          return pair;
        };
        for (let i = 0; i < cohorts; i++) for (let round = 0; round < warmup + samples; round++) {
          for (let j = 0; j < roles.length; j++) {
            const role = (i + j + Math.floor(round / 2)) % roles.length;
            for (let k = 0; k < records.length; k++) {
              const task = (i + k + j + round) % records.length;
              const order = (i + role + task + round) % 2 ? "separate" : "combined";
              const pair = await measure(i, roles[role]!, records[task]!, order);
              if (round >= warmup) observations.push(pair);
            }
          }
        }
        expect(stack.rejected()).toBe(0);
        for (const local of [db, reference]) {
          const count = await local.prepare("select count(*) n from admetos_mcp_read_redemptions").first<number>("n");
          expect(count).toBe(3 * cohorts * (warmup + samples));
        }
        console.log("MCP_RECORD_TRIALS " + JSON.stringify({ format: "admetos.record-load/v1", cohorts, warmup, samples, observations }));
      } finally { await stack.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 180_000,
);
