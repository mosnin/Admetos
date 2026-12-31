import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { z } from "zod";
import { AppManifest, InboxMessage, MESSAGING_TOOLS, SendRequest, SendResult } from "@admetos/contracts";
import { captureAppContract, reviewCatalog } from "@admetos/conformance/review";
import { defineApp } from "@admetos/sdk/app";
import { memoryStore, sqliteStore, type AtomicStore } from "@admetos/sdk/storage";
import { receiveOne, type Mailbox } from "../../../packages/conformance/templates/notes/src/mailbox.js";
import { messagingManifest } from "../src/manifest.js";
import { listTools } from "../src/mcp.js";
import { AGENT, ALICE, ORG_A, agentToken, harness, productToken } from "./harness.js";

// A private candidate for this review only. No serving, registration, sends or provider.
const original = AppManifest.parse(messagingManifest("https://messaging.admetos.org"));
const candidate = defineApp({
  manifest: { ...original, mcp: { url: original.mcp!.url } },
  tools: {
    inbox: {
      description: MESSAGING_TOOLS[0].description, scopes: ["messaging:read"], agents: true,
      policy: { effect: "read", output: "untrusted" },
      input: z.strictObject({ limit: z.number().int().min(1).max(50).optional() }),
      output: z.strictObject({ messages: z.array(InboxMessage.strict()).max(50) }),
    },
    send: {
      description: MESSAGING_TOOLS[1].description, scopes: ["messaging:send"], agents: true,
      policy: { effect: "external", compensation: "none", cardinality: { recipients: 1 }, output: "trusted" },
      input: SendRequest.strict(), keyArgument: "idempotencyKey",
      output: z.strictObject({ message: SendResult.strict() }),
    },
  },
});

it("reviews the real two-tool definition, keeping the missing reply contract unresolved", async () => {
  const listing = { tools: listTools({ orgId: ORG_A, agent: AGENT, scopes: ["messaging:read", "messaging:send"] }) };
  const report = await reviewCatalog({ manifest: original, listing }, captureAppContract(candidate));
  expect(report.candidate?.declarationChanges).toEqual([]);
  expect(report.tools.map(row => row.tool)).toEqual(["inbox","send"]);
  for (const row of report.tools) {
    expect(row.candidate).toMatchObject({
      present: true, description: "same", scopes: "same",
      output: { schema: "unresolved", upgrade: "unresolved", rollback: "unresolved" },
    });
  }
  expect(report.tools[0]?.candidate).toMatchObject({
    input: { upgrade: "contained", rollback: "contained" },
  });
});

type Channel = "agent" | "product" | "host";
const id = (index: number) => "msg_" + String(index).padStart(26, "0");

function fixture(channel: Channel, count: number) {
  const h = harness({ provider: false });
  const party = channel === "product" ? "app:podium" : "agent:" + AGENT;
  for (let i = 1; i <= count; i++) {
    h.raw.prepare(`INSERT INTO messages (id,direction,person_id,org_id,channel,party,text,status,created_at)
      VALUES (?,'in',?,?,'imessage',?,'Local fixture','received',?)`)
      .run(id(i), ALICE, ORG_A, party, h.state.clock + i);
  }
  const path = channel === "host" ? "/v1/agents/" + AGENT + "/inbox" : "/v1/inbox";
  const token = () => channel === "host" ? productToken({ app: "agents" }) : productToken({ scope: "messaging:read" });
  return {
    marked: () => h.raw.prepare("SELECT count(*) AS n FROM messages WHERE read_at IS NOT NULL").get()!.n,
    async fetch(limit = 1) {
      const req = candidate.tools.inbox.input.parse({ limit });
      const r = channel === "agent"
        ? await h.rpc(agentToken({ scope: "messaging:read" }), "tools/call", { name: "inbox", arguments: req })
        : await h.call("GET", path + "?limit=" + limit, token());
      expect(r.status).toBe(200);
      const value = channel === "agent" ? r.json.result.structuredContent : r.json;
      return candidate.tools.inbox.output.parse(value).messages;
    },
    async ack(ids: string[]) {
      if (channel === "agent") throw new Error("The agent tool marks during the read");
      const r = await h.call("POST", path + "/ack", token(), { ids });
      expect(r.status).toBe(200);
      return z.number().int().min(0).max(ids.length).parse(r.json.acknowledged);
    },
  };
}

for (const channel of ["agent", "product", "host"] as const) {
  for (const n of [1, 2]) {
    it(channel + " retrieves from its own destination across three delivery outcomes with " + n + " item(s)", async () => {
      for (const initial of ["missed","lost","delivered"]) {
        const source = fixture(channel, n);
        if (initial !== "missed") {
          const observed = await source.fetch();
          if (initial === "delivered") expect(observed.map(m => m.id)).toEqual([id(1)]);
        }
        const consumed = channel === "agent" && initial !== "missed";
        expect(source.marked()).toBe(Number(consumed));
        const second = await source.fetch();
        expect(second.map(m => m.id)).toEqual(consumed ? n === 1 ? [] : [id(2)] : [id(1)]);
        if (channel === "agent") {
          expect(source.marked()).toBe(Math.min(n, 1 + Number(consumed)));
        } else {
          expect(source.marked()).toBe(0);
          expect(await source.ack([id(1)])).toBe(1);
          expect(await source.ack([id(1)])).toBe(0);
          expect(source.marked()).toBe(1);
          expect((await source.fetch()).map(m => m.id)).toEqual(n === 1 ? [] : [id(2)]);
        }
      }
    });
  }
}

const key = "app/received";
function worker(channel: "host" | "product", store: AtomicStore) {
  const source = fixture(channel, 1);
  const grant = { installationId: "review", revision: 1 };
  const mailbox: Mailbox = {
    destination: channel === "host" ? { kind: "agent", id: AGENT, orgId: ORG_A } : { kind: "app", id: "podium", orgId: ORG_A },
    source: { inbox: options => source.fetch(options?.limit), acknowledge: ids => source.ack(ids) },
    grant,
    ownerFor: () => store,
    current: () => grant,
    apply(tx) { tx.put(key, String(1 + Number(tx.get(key) ?? 0))); },
  };
  return { mailbox, source, applied: () => Number(store.transaction(tx => tx.get(key)) ?? 0) };
}

for (const channel of ["product","host"] as const) {
  for (const adapter of ["memory","sqlite"]) {
    const init = () => worker(channel, adapter === "memory" ? memoryStore() : sqliteStore(new DatabaseSync(":memory:")));

    it(channel + " " + adapter + " recovers through interruption on either side of commit and acknowledgement", async () => {
      for (const cut of ["observe","apply","before ack","after ack","none"]) {
        const { mailbox, source, applied } = init();
        const interrupted: Mailbox = {
          ...mailbox,
          source: {
            async inbox() {
              const page = await source.fetch();
              if (cut === "observe") throw new Error("Read interrupted");
              return page;
            },
            async acknowledge(ids) {
              if (cut === "before ack") throw new Error("Acknowledgement unavailable");
              const changed = await source.ack(ids);
              if (cut === "after ack") throw new Error("Reply unavailable");
              return changed;
            },
          },
          apply(tx, message) {
            mailbox.apply(tx, message);
            if (cut === "apply") throw new Error("Transaction interrupted");
          },
        };
        if (cut === "observe" || cut === "apply") {
          await expect(receiveOne(interrupted)).rejects.toThrow(/interrupted/);
          expect(applied()).toBe(0);
        } else {
          expect(await receiveOne(interrupted)).toEqual({ local: "applied", ack: cut === "none" ? "changed" : "unconfirmed" });
          expect(applied()).toBe(1);
        }
        const settled = cut === "after ack" || cut === "none";
        expect(source.marked()).toBe(Number(settled));
        const recovery = await receiveOne(mailbox);
        expect(recovery).toEqual(settled ? { local: "empty", ack: "none" } :
          { local: cut === "before ack" ? "duplicate" : "applied", ack: "changed" });
        expect(applied()).toBe(1);
        expect(source.marked()).toBe(1);
      }
    });

    it(channel + " " + adapter + " applies once when both readers already received the item", async () => {
      const { mailbox, source, applied } = init();
      let release!: () => void;
      const ready = new Promise<void>(resolve => { release = resolve; });
      let read = 0;
      mailbox.source.inbox = async () => {
        const page = await source.fetch();
        expect(page).toHaveLength(1);
        if (++read === 2) release();
        await ready;
        return page;
      };
      const both = await Promise.all([receiveOne(mailbox), receiveOne(mailbox)]);
      expect(both.map(r => r.local).sort()).toEqual(["applied","duplicate"]);
      expect(both.map(r => r.ack).sort()).toEqual(["changed","unconfirmed"]);
      expect(source.marked()).toBe(1);
      expect(applied()).toBe(1);
    });
  }
}

it("detects both premature acknowledgement and a missing duplicate marker in the controls", async () => {
  const early = fixture("product", 1);
  const [first] = await early.fetch();
  expect(await early.ack([first!.id])).toBe(1);
  // Simulate a stop before committing the local result. Recovery has no input.
  expect(await early.fetch()).toEqual([]);

  const late = fixture("host", 1);
  const firstPage = await late.fetch();
  const repeatedPage = await late.fetch();
  // Without a local marker both pages are eligible for application.
  expect([...firstPage, ...repeatedPage].map(m => m.id)).toEqual([id(1), id(1)]);
});
