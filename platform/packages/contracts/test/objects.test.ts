import { describe, expect, it } from "vitest";
import { AppManifest, EventObjectData, formatUrn, manifestProblems, objectUrl, ObjectCard, ObjectUrn, parseUrn, universalKindOf } from "../src/index.js";
import { homeOf, MAX_SLUG_LENGTH, OBJECT_URN_PATTERN } from "../src/placement.js";

const decls = [
  { kind: "task", is: "work", url: "https://operate.admetos.org/t/{id}" },
  { kind: "contact", is: "person", url: "https://scalar.admetos.org/c/{id}" },
] as const;

describe("object urns", () => {
  it("round-trips", () => {
    const urn = formatUrn("operate", "task", "k57a_9.x~");
    expect(urn).toBe("urn:admetos:operate:task:k57a_9.x~");
    expect(parseUrn(urn)).toEqual({ app: "operate", kind: "task", id: "k57a_9.x~" });
  });
  it("uses one grammar in declarations, the record parser and placement", () => {
    for (const a of [1, 2, MAX_SLUG_LENGTH, MAX_SLUG_LENGTH + 1]) {
      for (const k of [0, 1, 40, 41]) {
        for (const n of [0, 1, 128, 129]) {
          const app = "a".repeat(a), kind = "k".repeat(k), id = "i".repeat(n);
          const text = `urn:admetos:${app}:${kind}:${id}`;
          const valid = a >= 2 && a <= 40 && k >= 1 && k <= 40 && n >= 1 && n <= 128;
          expect(OBJECT_URN_PATTERN.test(text)).toBe(valid);
          expect(ObjectUrn.safeParse(text).success).toBe(valid);
          expect(parseUrn(text)).toEqual(valid ? { app, kind, id } : null);
          if (valid) {
            expect(formatUrn(app, kind, id)).toBe(text);
            expect(homeOf("org_example1", text)).toBeTypeOf("number");
          } else {
            expect(() => formatUrn(app, kind, id)).toThrow();
            expect(() => homeOf("org_example1", text)).toThrow();
          }
        }
      }
    }
    expect(parseUrn(["urn:admetos:ab:task:123"] as unknown as string)).toBeNull();
  });

  it("refuses what is not one", () => {
    for (const bad of ["urn:admetos:app:operate", "urn:admetos:Operate:task:1", "urn:admetos:operate:Task:1", "urn:admetos:operate:task:a/b", "urn:admetos:operate:task:", "urn:x:operate:task:1"]) {
      expect(parseUrn(bad)).toBeNull();
    }
    expect(() => formatUrn("operate", "task", "a b")).toThrow();
    expect(() => formatUrn("operate", "task", 123 as unknown as string)).toThrow(TypeError);
  });
  it("preserves a legal record id when the URL is normalized", () => {
    for (const id of [".", ".."]) {
      const urn = formatUrn("operate", "task", id);
      expect(objectUrl(urn, decls as never)).toBeNull();
      const query = [{ ...decls[0], url: "https://operate.admetos.org/task?id={id}" }];
      expect(objectUrl(urn, query)).toBe(`https://operate.admetos.org/task?id=${id}`);
    }
    const urn = formatUrn("operate", "task", "abc");
    for (const url of ["https://operate.example/{id}/../other", "https://{id}.example/", "https://operate.example/no-slot"]) {
      expect(objectUrl(urn, [{ ...decls[0], url }])).toBeNull();
    }
    expect(objectUrl(urn, [{ ...decls[0], url: "https://operate.example/#q={id}" }])).toBe("https://operate.example/#q=abc");
  });

  it("resolves to the declared url and kind, encoding the id", () => {
    expect(objectUrl("urn:admetos:operate:task:abc", decls as never)).toBe("https://operate.admetos.org/t/abc");
    expect(objectUrl("urn:admetos:operate:project:abc", decls as never)).toBeNull();
    expect(universalKindOf("urn:admetos:scalar:contact:1", decls as never)).toBe("person");
  });
});

describe("cards and event data", () => {
  it("accepts a work card with an assignee ref and links", () => {
    const d = EventObjectData.parse({
      object: { is: "work", title: "Send the deck", state: "open", assignee: { urn: "urn:admetos:operate:member:u1", is: "person" } },
      links: [{ rel: "from", urn: "urn:admetos:podium:call:c9", is: "meeting", title: "Weekly sync" }],
    });
    expect(d.links?.[0]?.rel).toBe("from");
  });
  it("refuses an unknown relation, kind or state", () => {
    expect(EventObjectData.safeParse({ links: [{ rel: "likes", urn: "urn:admetos:a1:b:c" }] }).success).toBe(false);
    expect(ObjectCard.safeParse({ is: "widget", title: "x" }).success).toBe(false);
    expect(ObjectCard.safeParse({ is: "work", title: "x", state: "maybe" }).success).toBe(false);
  });
  it("accepts an organization and a person pointing at one", () => {
    expect(ObjectCard.safeParse({ is: "organization", title: "Acme", domain: "acme.test" }).success).toBe(true);
    expect(ObjectCard.safeParse({ is: "person", title: "Ada", organization: { urn: "urn:admetos:scalar:company:c1", is: "organization" } }).success).toBe(true);
  });
  it("caps links", () => {
    const links = Array.from({ length: 21 }, (_, i) => ({ rel: "mentions", urn: `urn:admetos:operate:task:${i}` }));
    expect(EventObjectData.safeParse({ links }).success).toBe(false);
  });
});

describe("manifest objects", () => {
  const base = {
    manifestVersion: 1, id: "operate", name: "Operate", description: "Work", homepage: "https://operate.admetos.org",
    publisher: { name: "Admetos", url: "https://admetos.org", firstParty: true },
    auth: { redirectUris: ["https://operate.admetos.org/api/auth/admetos/callback"], scopes: ["openid"] },
  };
  it("accepts a declaration on the app's own host", () => {
    const m = AppManifest.parse({ ...base, objects: [decls[0]] });
    expect(manifestProblems(m)).toEqual([]);
  });
  it("flags a url on someone else's host, a duplicate kind, and a template without one {id}", () => {
    const m = AppManifest.parse({ ...base, objects: [{ kind: "task", is: "work", url: "https://evil.example/t/{id}" }] });
    expect(manifestProblems(m).join()).toMatch(/objects.task/);
    expect(AppManifest.safeParse({ ...base, objects: [decls[0], decls[0]] }).success).toBe(false);
    expect(AppManifest.safeParse({ ...base, objects: [{ kind: "task", is: "work", url: "https://operate.admetos.org/t/{id}/{id}" }] }).success).toBe(false);
  });
});

describe("object references", () => {
  it("reads a bare urn and the resolver's links on admetos.org, and nothing else", async () => {
    const { objectUrnFromReference } = await import("../src/index.js");
    const urn = "urn:admetos:operate:task:k57a";
    expect(objectUrnFromReference(urn)).toBe(urn);
    expect(objectUrnFromReference(` ${urn} `)).toBe(urn);
    expect(objectUrnFromReference(`https://accounts.admetos.org/l/${encodeURIComponent(urn)}`)).toBe(urn);
    expect(objectUrnFromReference(`https://admetos.org/l/${urn}`)).toBe(urn);
    expect(objectUrnFromReference(`<https://accounts.admetos.org/l/${encodeURIComponent(urn)}|a task>`)).toBe(urn);
    for (const bad of [
      "urn:admetos:operate:task",
      `http://accounts.admetos.org/l/${urn}`,
      `https://accounts.admetos.org.evil.example/l/${urn}`,
      `https://evil-admetos.org/l/${urn}`,
      `https://accounts.admetos.org/x/${urn}`,
      `https://accounts.admetos.org/l/${urn}/more`,
      `https://user@accounts.admetos.org/l/${urn}`,
      `https://accounts.admetos.org:8443/l/${urn}`,
      "https://accounts.admetos.org/l/%E0%A4%A",
      "not a link",
    ]) {
      expect(objectUrnFromReference(bad), bad).toBeNull();
    }
  });
});
