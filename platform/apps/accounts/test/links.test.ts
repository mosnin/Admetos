import { describe, expect, it } from "vitest";
import { ManifestRejected } from "../src/clients.js";
import { ISSUER, manifest, operatorBrowser, register, setup, type Env } from "./helpers.js";

/** Notes, declaring its notes as documents and its threads as threads. */
function withObjects(objects: unknown[] = [
  { kind: "note", is: "document", url: "https://notes.example.com/n/{id}" },
  { kind: "thread", is: "thread", url: "https://notes.example.com/t/{id}?view=full" },
]) {
  return { ...(manifest() as object), objects };
}

async function get(env: Env, path: string) {
  return env.app.request(`${ISSUER}${path}`);
}

describe("link resolver", () => {
  it("sends a person to the page the owning app declared", async () => {
    const env = await setup();
    await register(env, withObjects());
    const res = await get(env, "/l/urn:admetos:notes:note:n_42");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://notes.example.com/n/n_42");
    expect(res.headers.get("cache-control")).toBe("no-store");
    // Encoded the way a careful client sends it, too.
    const encoded = await get(env, `/l/${encodeURIComponent("urn:admetos:notes:thread:t.1~x")}`);
    expect(encoded.headers.get("location")).toBe("https://notes.example.com/t/t.1~x?view=full");
  });

  it("answers the same question as JSON", async () => {
    const env = await setup();
    await register(env, withObjects());
    const res = await get(env, `/v1/resolve?urn=${encodeURIComponent("urn:admetos:notes:note:n_42")}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toEqual({ urn: "urn:admetos:notes:note:n_42", app: "notes", kind: "note", is: "document", url: "https://notes.example.com/n/n_42" });
    const bad = await get(env, "/v1/resolve?urn=urn:admetos:app:notes");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("invalid_request");
    expect((await get(env, "/v1/resolve")).status).toBe(400);
    const unknown = await get(env, "/v1/resolve?urn=urn:admetos:notes:page:1");
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { error: string }).error).toBe("not_found");
  });

  it("shows a small page for anything no app opens", async () => {
    const env = await setup();
    await register(env, withObjects());
    for (const path of ["/l/urn:admetos:notes:page:1", "/l/urn:admetos:ledger:note:1", "/l/not-a-urn", "/l/urn:admetos:app:notes"]) {
      const res = await get(env, path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("location")).toBeNull();
      const html = await res.text();
      expect(html).toContain("<h1>Link not found</h1>");
      expect(html).toContain('data-layout="auth"');
    }
  });

  it("re-checks the host against the app's registered hosts, and follows a re-registration", async () => {
    const env = await setup();
    const app = await register(env, withObjects());
    // A row changed behind the manifest check: its declaration now points elsewhere.
    const row = env.sqlite.prepare(`select "metadata" from "oauthClient" where "clientId" = ?`).get(app.clientId) as { metadata: string };
    const tampered = row.metadata.replace("https://notes.example.com/n/{id}", "https://evil.example/n/{id}");
    env.sqlite.prepare(`update "oauthClient" set "metadata" = ? where "clientId" = ?`).run(tampered, app.clientId);
    expect((await get(env, "/l/urn:admetos:notes:note:1")).status).toBe(404);
    expect((await get(env, "/v1/resolve?urn=urn:admetos:notes:note:1")).status).toBe(404);
    // Registering again writes the declaration back; dropping a kind stops resolving it.
    await register(env, withObjects([{ kind: "note", is: "document", url: "https://notes.example.com/notes/{id}" }]));
    expect((await get(env, "/l/urn:admetos:notes:note:1")).headers.get("location")).toBe("https://notes.example.com/notes/1");
    expect((await get(env, "/l/urn:admetos:notes:thread:1")).status).toBe(404);
  });

  it("stops resolving a disabled app", async () => {
    const env = await setup();
    const app = await register(env, withObjects());
    env.sqlite.prepare(`update "oauthClient" set "disabled" = 1 where "clientId" = ?`).run(app.clientId);
    expect((await get(env, "/l/urn:admetos:notes:note:1")).status).toBe(404);
  });
});

describe("objects in manifests", () => {
  const elsewhere = [{ kind: "note", is: "document", url: "https://evil.example/n/{id}" }];

  it("refuses a declaration off the app's hosts at registration and on review", async () => {
    const env = await setup();
    await expect(register(env, withObjects(elsewhere))).rejects.toBeInstanceOf(ManifestRejected);
    const res = await (await operatorBrowser(env)).post("/operator/apps/review", { manifest: JSON.stringify(withObjects(elsewhere)) });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("objects.note: url host is not the homepage or a redirect host");
  });

  it("shows the declared objects on review", async () => {
    const env = await setup();
    const res = await (await operatorBrowser(env)).post("/operator/apps/review", { manifest: JSON.stringify(withObjects()) });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<dt>Objects</dt>");
    expect(html).toContain("note is document https://notes.example.com/n/{id}");
  });
});

describe("openers (ADR 0053 decision 25)", () => {
  const FILE = "urn:admetos:drive:file:fil_abcdefgh12345678";
  const opens = [{ label: "Notes page", types: ["text/*"], url: "https://notes.example.com/open?file={urn}" }];
  const openers = async (env: Env, urn: string, type: string) => get(env, `/v1/openers?urn=${encodeURIComponent(urn)}&type=${encodeURIComponent(type)}`);

  it("lists the apps that open a Drive file of the type, with the page for this file", async () => {
    const env = await setup();
    await register(env, { ...(manifest() as object), opens });
    const res = await openers(env, FILE, "text/markdown");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ openers: [{ app: "notes", label: "Notes page", url: `https://notes.example.com/open?file=${encodeURIComponent(FILE)}` }] });
    expect(((await (await openers(env, FILE, "application/pdf")).json()) as { openers: unknown[] }).openers).toEqual([]);
    expect((await openers(env, "urn:admetos:notes:note:1", "text/plain")).status).toBe(400);
    expect((await openers(env, FILE, "")).status).toBe(400);
  });

  it("refuses an opener off the app's hosts, and a manifest whose url lacks {urn}", async () => {
    const env = await setup();
    await expect(register(env, { ...(manifest() as object), opens: [{ ...opens[0], url: "https://notes.example.com/open" }] })).rejects.toBeInstanceOf(ManifestRejected);
    const app = await register(env, { ...(manifest() as object), opens });
    const row = env.sqlite.prepare(`select "metadata" from "oauthClient" where "clientId" = ?`).get(app.clientId) as { metadata: string };
    env.sqlite.prepare(`update "oauthClient" set "metadata" = ? where "clientId" = ?`).run(row.metadata.replace("notes.example.com/open", "evil.example/open"), app.clientId);
    expect(((await (await openers(env, FILE, "text/plain")).json()) as { openers: unknown[] }).openers).toEqual([]);
  });
});
