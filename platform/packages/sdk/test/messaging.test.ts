import { describe, expect, it } from "vitest";
import { MessagingError, messagingClient } from "../src/messaging.js";

function fakeFetch() {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/token")) return Response.json({ access_token: "tok_1", token_type: "Bearer", expires_in: 300 });
    if (url.endsWith("/v1/messages")) return Response.json({ message: { id: "msg_01jx0000000000000000000001", status: "sent" } }, { status: 202 });
    if (url.includes("/v1/inbox?")) return Response.json({ messages: [{ id: "msg_01jx0000000000000000000002", person: "usr_alice0001", channel: "imessage", senderProof: "platform", text: "hi", receivedAt: 1 }] });
    if (url.endsWith("/v1/inbox/ack")) return Response.json({ error: "forbidden" }, { status: 403 });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, f };
}

describe("messagingClient", () => {
  it("mints the installation token once at the messaging audience and sends", async () => {
    const { calls, f } = fakeFetch();
    const c = messagingClient({ url: "https://messaging.example.com/", issuer: "https://accounts.example.com", clientId: "cl_x", clientSecret: "s", org: "org_aaaaaaaa", fetch: f });
    expect(await c.send({ person: "usr_alice0001", text: "hi", idempotencyKey: "key-0001" })).toEqual({ id: "msg_01jx0000000000000000000001", status: "sent" });
    expect((await c.inbox()).map((m) => m.text)).toEqual(["hi"]);
    const tokenCalls = calls.filter((x) => x.url.endsWith("/token"));
    expect(tokenCalls).toHaveLength(1);
    const form = new URLSearchParams(String(tokenCalls[0]!.init.body));
    expect(form.get("resource")).toBe("urn:admetos:messaging");
    expect(form.get("org")).toBe("org_aaaaaaaa");
    expect(calls.find((x) => x.url === "https://messaging.example.com/v1/messages")!.init.headers).toMatchObject({ authorization: "Bearer tok_1" });
    await expect(c.acknowledge(["msg_01jx0000000000000000000002"])).rejects.toBeInstanceOf(MessagingError);
  });
});
