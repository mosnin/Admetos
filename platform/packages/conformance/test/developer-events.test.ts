import { DEVELOPER_EVENT_TYPES } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import { checkDeveloperEvent, fakeDirectConnector } from "../src/index.js";

const CONNECTION = "urn:admetos:connections:connection:con_0123456789abcdefghijklmnop";
const SHA = "a".repeat(40);

describe("developer events on the bus (ADR 0046)", () => {
  it("passes an event that is ids, refs and the connection", () => {
    const data = { connection: CONNECTION, repository: { id: "42", fullName: "acme/web" }, ref: "refs/heads/main", before: SHA, after: "b".repeat(40), forced: false, deleted: false, deliveryId: "d-1" };
    expect(checkDeveloperEvent(DEVELOPER_EVENT_TYPES.githubPush, data)).toEqual([]);
  });

  it("refuses free text, a person, or a missing connection", () => {
    const data = { repository: { id: "42", fullName: "acme/web" }, ref: "refs/heads/main", before: SHA, after: SHA, forced: false, deleted: false, deliveryId: "d-1", message: "fix", author: { email: "a@example.com" } };
    const problems = checkDeveloperEvent(DEVELOPER_EVENT_TYPES.githubPush, data);
    expect(problems.some((p) => p.includes("schema"))).toBe(true);
    expect(problems.some((p) => p.includes("data.message"))).toBe(true);
    expect(problems.some((p) => p.includes("data.author.email"))).toBe(true);
    expect(problems.some((p) => p.includes("names no connection"))).toBe(true);
    expect(checkDeveloperEvent("com.admetos.connections.github.issue", {})).toEqual(["com.admetos.connections.github.issue: not a developer event type"]);
  });
});

describe("the fake direct connector", () => {
  it("links in two steps only for an installation the person may use", async () => {
    const fake = fakeDirectConnector("github");
    const base = { redirectUri: "https://accounts.example/connections/link/github", state: "s", codeVerifier: "v", codeChallenge: "c" };
    const first = await fake.complete({ ...base, params: { installation_id: "1001" } });
    expect(first).toMatchObject({ kind: "continue", candidate: "1001" });
    expect(await fake.complete({ ...base, params: { code: "x" }, candidate: "1001" })).toMatchObject({ kind: "linked", externalId: "1001" });
    expect(await fake.complete({ ...base, params: { code: "x" }, candidate: "2002" })).toEqual({ kind: "refused", reason: "mismatch" });
    await fake.execute({ tool: "github_get_repository", arguments: {}, link: { externalId: "1001" } });
    expect(fake.calls).toHaveLength(1);
  });
});
