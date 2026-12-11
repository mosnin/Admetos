import { describe, expect, it } from "vitest";
import { checkMessagingProvider } from "@admetos/conformance";
import { birdProvider, parseBirdLines, readBirdDelivery } from "../src/bird.js";
import { BIRD_KEY, BIRD_SMS, BIRD_URL, BIRD_WHATSAPP, birdSign, fixture, photonSign } from "./providers.js";

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const LINES = { sms: { channelId: BIRD_SMS, address: "+15550100901" }, whatsapp: { channelId: BIRD_WHATSAPP, address: "+15550100902" } };
const CONFIGURED = new Map([
  [BIRD_SMS, "sms" as const],
  [BIRD_WHATSAPP, "whatsapp" as const],
]);

function signed(body: string, o: { now?: number; key?: string; url?: string } = {}) {
  const ts = String(Math.floor((o.now ?? NOW) / 1000));
  return new Headers({ "content-type": "application/json", "messagebird-request-timestamp": ts, "messagebird-signature": birdSign(ts, o.url ?? BIRD_URL, body, o.key) });
}

const provider = (f?: typeof fetch) => birdProvider({ accessKey: "bird-test-access-key", workspaceId: "ws-test", signingKey: BIRD_KEY, webhookUrl: BIRD_URL, lines: LINES, ...(f ? { fetch: f } : {}) });

describe("the Bird adapter", () => {
  it("passes the provider checks with Bird's subscription signature", async () => {
    const results = await checkMessagingProvider(
      {
        provider: provider(),
        sample: { channel: "sms", from: "+1 (555) 010-0101", normalized: "+15550100101" },
        async delivery(m) {
          const body = JSON.stringify({ service: "channels", event: "sms.inbound", payload: { id: m.id, channelId: BIRD_SMS, sender: { contact: { identifierValue: m.from } }, body: { type: "text", text: { text: m.text } } } });
          const ts = String(m.timestamp ?? Math.floor(m.at / 1000));
          return { headers: new Headers({ "messagebird-request-timestamp": ts, "messagebird-signature": birdSign(ts, BIRD_URL, body, m.secret ?? BIRD_KEY) }), body };
        },
      },
      NOW,
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("passes them with Standard Webhooks signing too", async () => {
    const key = "whsec_" + btoa("bird-standard-webhooks-secret!!!");
    const p = birdProvider({ accessKey: "k", workspaceId: "ws", signingKey: key, webhookUrl: BIRD_URL, lines: LINES });
    const results = await checkMessagingProvider(
      {
        provider: p,
        sample: { channel: "whatsapp", from: "+15550100101", normalized: "+15550100101" },
        async delivery(m) {
          const body = JSON.stringify({ service: "channels", event: "whatsapp.inbound", payload: { id: `in_${m.id}`, channelId: BIRD_WHATSAPP, sender: { contact: { identifierValue: m.from } }, body: { type: "text", text: { text: m.text } } } });
          const ts = String(m.timestamp ?? Math.floor(m.at / 1000));
          return { headers: new Headers({ "webhook-id": m.id, "webhook-timestamp": ts, "webhook-signature": photonSign(m.id, ts, body, m.secret ?? key) }), body };
        },
      },
      NOW,
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("signs over the URL it was posted to, and refuses an unsigned delivery", async () => {
    const body = JSON.stringify(fixture("bird-sms-inbound.json"));
    expect((await provider().accept!({ headers: signed(body), body, now: NOW }))?.messages).toHaveLength(1);
    expect(await provider().accept!({ headers: signed(body, { url: "https://elsewhere.example.com/hook" }), body, now: NOW })).toBeNull();
    expect(await provider().accept!({ headers: new Headers({ "content-type": "application/json" }), body, now: NOW })).toBeNull();
    expect(await provider().accept!({ headers: signed(body, { now: NOW - 6 * 60_000 }), body, now: NOW })).toBeNull();
  });

  it("reads inbound messages and receipts from the fixtures, and nothing from other channels", () => {
    expect(readBirdDelivery("d1", fixture("bird-sms-inbound.json"), NOW, CONFIGURED)).toEqual({
      messages: [
        {
          deliveryId: "d1",
          providerMessageId: "9a3c1f2e-0000-4000-8000-000000000001",
          channel: "sms",
          from: "+15550100101",
          conversation: `${BIRD_SMS}:+15550100101`,
          line: BIRD_SMS,
          text: "Is the deploy done?",
          senderKind: "human",
          at: NOW,
        },
      ],
      receipts: [],
    });
    expect(readBirdDelivery("d2", fixture("bird-sms-delivered.json"), NOW, CONFIGURED)).toEqual({ messages: [], receipts: [{ deliveryId: "d2", providerMessageId: "bird_out_1", status: "delivered", at: NOW }] });
    const failed = structuredClone(fixture("bird-sms-delivered.json")) as { payload: { status: string } };
    failed.payload.status = "delivery_failed";
    expect(readBirdDelivery("d3", failed, NOW, CONFIGURED).receipts[0]!.status).toBe("failed");
    const foreign = structuredClone(fixture("bird-sms-inbound.json")) as { payload: { channelId: string } };
    foreign.payload.channelId = "11111111-0000-4000-8000-000000000000";
    expect(readBirdDelivery("d4", foreign, NOW, CONFIGURED)).toEqual({ messages: [], receipts: [] });
    const image = structuredClone(fixture("bird-sms-inbound.json")) as { payload: { body: unknown } };
    image.payload.body = { type: "image", image: {} };
    expect(readBirdDelivery("d5", image, NOW, CONFIGURED).messages).toEqual([]);
  });

  it("dedupes a retried subscription delivery on its body", async () => {
    const body = JSON.stringify(fixture("bird-sms-inbound.json"));
    const a = await provider().accept!({ headers: signed(body), body, now: NOW });
    const b = await provider().accept!({ headers: signed(body, { now: NOW + 60_000 }), body, now: NOW + 60_000 });
    expect(a!.messages[0]!.deliveryId).toBe(b!.messages[0]!.deliveryId);
  });

  it("sends with the access key and the service's key as the reference, and reads a refusal as failed", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let status = "accepted";
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ id: "bird_out_1", status }, { status: 202 });
    }) as unknown as typeof fetch;
    const r = await provider(f).send({ channel: "whatsapp", to: "+15550100101", text: "hi", key: "msg_1" });
    expect(r).toEqual({ providerMessageId: "bird_out_1", conversation: `${BIRD_WHATSAPP}:+15550100101` });
    expect(calls[0]!.url).toBe(`https://api.bird.com/workspaces/ws-test/channels/${BIRD_WHATSAPP}/messages`);
    expect(calls[0]!.init.headers).toMatchObject({ authorization: "AccessKey bird-test-access-key", "idempotency-key": "msg_1" });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ receiver: { contacts: [{ identifierKey: "phonenumber", identifierValue: "+15550100101" }] }, body: { type: "text", text: { text: "hi" } }, reference: "msg_1" });
    status = "failed";
    await expect(provider(f).send({ channel: "sms", to: "+15550100101", text: "hi", key: "msg_2" })).rejects.toThrow();
    await expect(provider(f).send({ channel: "imessage", to: "+15550100101", text: "hi", key: "msg_3" })).rejects.toThrow();
    expect(await provider(f).prepare({ channel: "sms", key: "hdl_1" })).toEqual({ to: "+15550100901" });
  });

  it("parses BIRD_CHANNELS and drops what it cannot use", () => {
    expect(parseBirdLines(JSON.stringify({ sms: { channelId: BIRD_SMS, address: "+1 555 010 0901" }, whatsapp: { channelId: "nope!", address: "+15550100902" }, imessage: LINES.sms }))).toEqual({ sms: { channelId: BIRD_SMS, address: "+15550100901" } });
    expect(parseBirdLines("{")).toEqual({});
    expect(parseBirdLines(undefined)).toEqual({});
  });
});
