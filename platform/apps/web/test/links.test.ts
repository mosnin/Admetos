import { OBJECT_URN_PATTERN } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import { accountsUrl, destinationFor, safeReturnPath, URN_PATTERN } from "../src/lib/links";
import { returnPath } from "../worker/paths";

describe("links", () => {
  it("keeps the URN pattern equal to the contract's", () => {
    expect(URN_PATTERN.source).toBe(OBJECT_URN_PATTERN.source);
    expect(destinationFor(`urn:admetos:${"a".repeat(40)}:task:1`).kind).toBe("product");
    expect(destinationFor(`urn:admetos:${"a".repeat(41)}:task:1`).kind).toBe("invalid");
  });

  it("opens platform objects in the app and hands everything else to Accounts", () => {
    expect(destinationFor("urn:admetos:govern:call_approval:apr_1")).toEqual({ kind: "app", path: "/governance?approval=apr_1" });
    expect(destinationFor("urn:admetos:govern:mandate:mnd_1")).toEqual({ kind: "app", path: "/governance/mandates?mandate=mnd_1" });
    expect(destinationFor("urn:admetos:govern:agent:agt_1")).toEqual({ kind: "app", path: "/agents/agt_1" });
    expect(destinationFor("urn:admetos:connections:connection:con_1")).toEqual({ kind: "app", path: "/connections?connection=con_1" });
    expect(destinationFor("urn:admetos:operate:task:tsk_1")).toEqual({ kind: "product", href: "https://accounts.admetos.org/l/urn%3Aadmetos%3Aoperate%3Atask%3Atsk_1" });
    expect(destinationFor("urn:admetos:agents:agent:..")).toEqual({ kind: "invalid" });
    expect(destinationFor("javascript:alert(1)")).toEqual({ kind: "invalid" });
    expect(destinationFor("urn:admetos:operate:task:../../x")).toEqual({ kind: "invalid" });
  });

  it("never returns to another origin after sign-in", () => {
    for (const bad of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)"]) expect(safeReturnPath(bad)).toBe("/");
    expect(safeReturnPath("/work/..//other.example")).toBe("/");
    expect(safeReturnPath("/agents/agt_1?tab=runs")).toBe("/agents/agt_1?tab=runs");
    expect(returnPath("/auth/logout")).toBe("/");
    expect(returnPath("/api/session")).toBe("/");
    expect(returnPath("/work")).toBe("/work");
  });

  it("links to the Accounts surfaces other teams own", () => {
    const team = { slug: "northwind", personal: false };
    expect(accountsUrl(team, "members")).toBe("https://accounts.admetos.org/orgs/northwind");
    expect(accountsUrl(team, "approvals")).toBe("https://accounts.admetos.org/orgs/northwind/approvals");
    expect(accountsUrl({ slug: "p-8k2m4q7xw1za", personal: true }, "cards")).toBe("https://accounts.admetos.org/cards");
  });
});
