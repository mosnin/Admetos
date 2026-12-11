import { describe, expect, it } from "vitest";
import { checkMessagingProvider, fakeMessagingProvider } from "@admetos/conformance";
import { PHOTON_VERSION, parsePhotonLines, photonProvider, readPhotonDelivery, readPhotonEvent, standardWebhookSignature } from "../src/photon.js";
import { fixture, photonSign } from "./providers.js";

// A test secret in the whsec_ form Standard Webhooks uses. Not a real one.
const SECRET = "whsec_" + btoa("photon-test-secret-photon-test!!");
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const LINES = { sms: { user: "pho_usr_sms0001", address: "+15550100901" }, telegram: { user: "pho_usr_tg0001", address: "https://t.me/example_admetos_bot" } };

function photonEvent(o: { id: string; from: string; text: string; platform?: string; kind?: string; type?: string; space?: string }) {
  return {
    type: o.type ?? "message.received",
    data: {
      object: {
        id: `pho_msg_${o.id}`,
        platform: o.platform ?? "imessage",
        sentBy: { handle: o.from, id: "pho_usr_person01", kind: o.kind ?? "human" },
        receivedBy: { handle: "+15550100900", id: "pho_usr_line0001", kind: "agent" },
        space: { id: "pho_spc_0001", kind: o.space ?? "direct" },
        content: { type: "text", format: "plain", text: o.text },
        status: "received",
        createdAt: new Date(NOW).toISOString(),
      },
    },
  };
}

async function signed(id: string, body: string, opts: { secret?: string; timestamp?: number } = {}) {
  const ts = String(opts.timestamp ?? Math.floor(NOW / 1000));
  return new Headers({ "content-type": "application/json", "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,bm90LWl0 ${await standardWebhookSignature(opts.secret ?? SECRET, id, ts, body)}` });
}

function recordingFetch() {
  const calls: { method: string; url: string; headers: Record<string, string>; body: any }[] = [];
  let n = 0;
  const f = (async (url: string, init: RequestInit) => {
    const headers = Object.fromEntries(Object.entries(init.headers as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ method: init.method!, url, headers, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/assignments")) return Response.json({ id: "pho_asg_0001", assignedPhoneNumber: "+15550100900", optIn: { state: "pending" } }, { status: 201 });
    if (url.endsWith("/users")) return Response.json({ id: "pho_usr_new0001" }, { status: 201 });
    if (url.endsWith("/spaces")) return Response.json({ id: "pho_spc_new0001" }, { status: 201 });
    if (url.endsWith("/messages")) return Response.json({ id: `pho_msg_out${++n}` }, { status: 201 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, fetch: f };
}

describe("the Photon adapter", () => {
  it("passes the provider checks", async () => {
    const provider = photonProvider({ apiKey: "pho_sk_test", projectId: "pho_prj_test", webhookSecret: SECRET, lines: LINES, imessage: true, fetch: recordingFetch().fetch });
    const results = await checkMessagingProvider(
      {
        provider,
        sample: { channel: "imessage", from: "+1 555 010 0101", normalized: "+15550100101" },
        async delivery(m) {
          const body = JSON.stringify(photonEvent({ id: m.id, from: m.from, text: m.text, platform: m.channel }));
          return { headers: await signed(m.id, body, { ...(m.secret ? { secret: m.secret } : {}), ...(m.timestamp ? { timestamp: m.timestamp } : {}) }), body };
        },
      },
      NOW,
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results).toHaveLength(7);
  });

  it("the fake passes the same checks", async () => {
    const fake = fakeMessagingProvider();
    const results = await checkMessagingProvider({ provider: fake, sample: { channel: "sms", from: "+15550100101", normalized: "+15550100101" }, delivery: (m) => fake.delivery(m) }, NOW);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("reads only direct text messages from people", () => {
    expect(readPhotonEvent("d", photonEvent({ id: "1", from: "+15550100101", text: "hi" }), NOW)[0]).toMatchObject({ channel: "imessage", from: "+15550100101", conversation: "pho_spc_0001", line: "pho_usr_line0001", senderKind: "human" });
    expect(readPhotonEvent("d", photonEvent({ id: "1", from: "+15550100101", text: "hi", kind: "agent" }), NOW)[0]!.senderKind).toBe("agent");
    expect(readPhotonEvent("d", photonEvent({ id: "1", from: "+15550100101", text: "hi", space: "group" }), NOW)).toEqual([]);
    expect(readPhotonEvent("d", photonEvent({ id: "1", from: "+15550100101", text: "hi", type: "message.read" }), NOW)).toEqual([]);
    expect(readPhotonEvent("d", photonEvent({ id: "1", from: "+15550100101", text: "hi", platform: "fax" }), NOW)).toEqual([]);
  });

  it("assigns and releases iMessage lines, and sends with the version and an idempotency key", async () => {
    const rec = recordingFetch();
    const provider = photonProvider({ apiKey: "pho_sk_test", projectId: "pho_prj_test", webhookSecret: SECRET, lines: LINES, imessage: true, fetch: rec.fetch });
    expect(provider.channels()).toEqual(["imessage", "sms", "telegram"]);
    expect(await provider.prepare({ channel: "imessage", address: "+15550100101", key: "hdl_1" })).toEqual({ to: "+15550100900", line: "pho_asg_0001" });
    expect(rec.calls[0]).toMatchObject({ method: "POST", url: "https://api.photon.codes/v1/projects/pho_prj_test/platforms/imessage/assignments", body: { handle: "+15550100101" } });
    expect(rec.calls[0]!.headers).toMatchObject({ authorization: "Bearer pho_sk_test", "photon-version": PHOTON_VERSION, "idempotency-key": "assign-hdl_1" });
    expect(await provider.prepare({ channel: "sms", address: "+15550100101", key: "hdl_2" })).toEqual({ to: "+15550100901" });

    await provider.send({ channel: "imessage", to: "+15550100101", text: "hi", key: "msg_1", conversation: "pho_spc_0001", line: "pho_usr_line0001", replyTo: "pho_msg_in1" });
    expect(rec.calls.at(-1)).toMatchObject({ url: "https://api.photon.codes/v1/projects/pho_prj_test/messages", body: { spaceId: "pho_spc_0001", senderId: "pho_usr_line0001", parentMessageId: "pho_msg_in1", content: { type: "text", format: "plain", text: "hi" } } });
    expect(rec.calls.at(-1)!.headers["idempotency-key"]).toBe("send-msg_1");

    // SMS with no conversation yet: a user and a space from the configured line, then the message.
    const before = rec.calls.length;
    const r = await provider.send({ channel: "sms", to: "+15550100101", text: "hello", key: "msg_2" });
    expect(rec.calls.slice(before).map((c) => c.url.split("/").pop())).toEqual(["users", "spaces", "messages"]);
    expect(rec.calls.at(-2)!.body).toEqual({ participantIds: ["pho_usr_sms0001", "pho_usr_new0001"], platform: "sms" });
    expect(r.conversation).toBe("pho_spc_new0001");

    // A shared iMessage line cannot start a conversation.
    await expect(provider.send({ channel: "imessage", to: "+15550100101", text: "x", key: "msg_3" })).rejects.toThrow();

    await provider.release({ channel: "imessage", line: "pho_asg_0001" });
    expect(rec.calls.at(-1)).toMatchObject({ method: "DELETE", url: "https://api.photon.codes/v1/projects/pho_prj_test/platforms/imessage/assignments/pho_asg_0001" });
  });

  it("reads the event as Photon documents it: no receivedBy, the line is the space's other participant", () => {
    expect(readPhotonEvent("pho_evt_EXAMPLE0001", fixture("photon-message-received.json"), NOW, { projectId: "pho_prj_test" })).toEqual([
      {
        deliveryId: "pho_evt_EXAMPLE0001",
        providerMessageId: "pho_msg_EXAMPLE0001",
        channel: "sms",
        from: "+15550100101",
        conversation: "pho_spc_0001",
        line: "pho_usr_sms0001",
        text: "Is the deploy done?",
        senderKind: "human",
        at: NOW,
      },
    ]);
  });

  it("ignores another API version and another project, and reads receipts", () => {
    const other = { ...(fixture("photon-message-received.json") as object), apiVersion: "2027-01-01" };
    expect(readPhotonEvent("d", other, NOW)).toEqual([]);
    expect(readPhotonEvent("d", fixture("photon-message-received.json"), NOW, { projectId: "pho_prj_other" })).toEqual([]);
    expect(readPhotonDelivery("pho_evt_EXAMPLE0002", fixture("photon-message-delivered.json"), NOW)).toEqual({ messages: [], receipts: [{ deliveryId: "pho_evt_EXAMPLE0002", providerMessageId: "pho_msg_out1", status: "delivered", at: NOW }] });
    const failed = { ...(fixture("photon-message-delivered.json") as object), type: "message.failed" };
    expect(readPhotonDelivery("d", failed, NOW).receipts[0]!.status).toBe("failed");
  });

  it("verifies the fixture signed independently with node:crypto", async () => {
    const provider = photonProvider({ apiKey: "k", projectId: "pho_prj_test", webhookSecret: SECRET, lines: LINES, imessage: false, fetch: recordingFetch().fetch });
    const body = JSON.stringify(fixture("photon-message-received.json"));
    const ts = String(Math.floor(NOW / 1000));
    const headers = new Headers({ "webhook-id": "pho_evt_EXAMPLE0001", "webhook-timestamp": ts, "webhook-signature": photonSign("pho_evt_EXAMPLE0001", ts, body, SECRET) });
    expect((await provider.accept!({ headers, body, now: NOW }))?.messages).toHaveLength(1);
  });

  it("treats a send Photon answers as failed as not sent", async () => {
    const f = (async () => Response.json({ id: "pho_msg_x", status: "failed" }, { status: 201 })) as unknown as typeof fetch;
    const provider = photonProvider({ apiKey: "k", projectId: "pho_prj_test", webhookSecret: SECRET, lines: LINES, imessage: true, fetch: f });
    await expect(provider.send({ channel: "imessage", to: "+15550100101", text: "hi", key: "m", conversation: "pho_spc_1", line: "pho_usr_l" })).rejects.toThrow();
  });

  it("parses PHOTON_LINES and drops what it cannot use", () => {
    expect(parsePhotonLines(JSON.stringify({ sms: LINES.sms, whatsapp: { user: "nope", address: "+15550100902" }, imessage: LINES.sms }))).toEqual({ sms: LINES.sms });
    expect(parsePhotonLines("{")).toEqual({});
    expect(parsePhotonLines(undefined)).toEqual({});
  });
});
