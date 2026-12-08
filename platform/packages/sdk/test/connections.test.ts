import { describe, expect, it } from "vitest";
import { CONNECTIONS_AUDIENCE } from "@admetos/contracts";
import { ConnectionsError, connectUrl, connectionsClient, connectionsTokens } from "../src/connections.js";
import { inTrace } from "../src/trace.js";

function recorder(answer: (url: URL, init: RequestInit) => Response) {
  const seen: { url: URL; init: RequestInit }[] = [];
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    seen.push({ url, init });
    return answer(url, init);
  }) as typeof fetch;
  return { f, seen };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("connections client", () => {
  it("executes with the token, carries the current trace, and returns a refusal as an answer", async () => {
    const { f, seen } = recorder(() => json({ ok: false, error: { code: "not_connected", message: "Gmail is not connected for the caller" }, receipt: "rcp_x" }));
    const client = connectionsClient({ url: "https://connections.example", token: () => "tok", fetch: f });
    const r = await inTrace("product", () => client.execute({ tool: "GMAIL_SEND_EMAIL", arguments: { to: "a@example.com" }, actor: { kind: "person", id: "usr_alice0001" } }));
    expect(r.error?.code).toBe("not_connected");
    const { url, init } = seen[0]!;
    expect(url.toString()).toBe("https://connections.example/v1/execute");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(headers.get("traceparent")).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toEqual({ tool: "GMAIL_SEND_EMAIL", arguments: { to: "a@example.com" }, actor: { kind: "person", id: "usr_alice0001" } });
  });

  it("lists toolkits and tools for an actor, and throws on an auth failure", async () => {
    const { f, seen } = recorder((url) => (url.pathname === "/v1/tools" ? json({ error: "forbidden", message: "missing scope connections:read" }, 403) : json({ toolkits: [{ slug: "gmail", name: "Gmail", kind: "connect", usable: true }] })));
    const client = connectionsClient({ url: "https://connections.example", token: () => "tok", fetch: f });
    expect(await client.toolkits({ actor: { kind: "agent", id: "agt_0123456789abcdef" } })).toHaveLength(1);
    expect(seen[0]!.url.searchParams.get("actor")).toBe("agent:agt_0123456789abcdef");
    await expect(client.tools(["gmail", "slack"])).rejects.toMatchObject({ status: 403, code: "forbidden" });
    expect(seen[1]!.url.searchParams.get("toolkits")).toBe("gmail,slack");
    const down = connectionsClient({ token: () => "tok", fetch: (async () => {
      throw new Error("refused");
    }) as typeof fetch });
    await expect(down.toolkits()).rejects.toBeInstanceOf(ConnectionsError);
  });

  it("asks Accounts for machine tokens at the connections audience and caches them per org", async () => {
    const { f, seen } = recorder(() => json({ access_token: "mt", token_type: "Bearer", expires_in: 300, scope: "connections:read connections:use" }));
    const tokens = connectionsTokens({ clientId: "cl_podium", clientSecret: "placeholder-secret", fetch: f });
    expect(await tokens("acme")).toBe("mt");
    expect(await tokens("acme")).toBe("mt");
    expect(seen).toHaveLength(1);
    const form = new URLSearchParams(String(seen[0]!.init.body));
    expect(form.get("grant_type")).toBe("client_credentials");
    expect(form.get("resource")).toBe(CONNECTIONS_AUDIENCE);
    expect(form.get("org")).toBe("acme");
  });

  it("links a person to the connect screen", () => {
    expect(connectUrl({ org: "acme", toolkit: "gmail", returnTo: "https://podium.example/app/w/acme/integrations" })).toBe(
      "https://accounts.admetos.org/orgs/acme/connections?toolkit=gmail&return_to=https%3A%2F%2Fpodium.example%2Fapp%2Fw%2Facme%2Fintegrations",
    );
  });
});
