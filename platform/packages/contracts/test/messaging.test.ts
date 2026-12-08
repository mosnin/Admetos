import { describe, expect, it } from "vitest";
import {
  ACCOUNTS_EVENT_TYPES,
  MESSAGING_APP,
  MESSAGING_SCOPES,
  SCOPES,
  ToolPolicyDeclaration,
  extractCode,
  inQuietHours,
  keywordOf,
  maskAddress,
  mayApproveByReply,
  messagingLifecycleEffect,
  messagingToolDeclarations,
  needsMessagingAudience,
  normalizeAddress,
  parseApprovalReply,
  parseDestinationKey,
  quietHoursEnd,
} from "../src/index.js";

describe("messaging contracts", () => {
  it("puts its scopes in the closed vocabulary and only needs its audience for them", () => {
    for (const s of MESSAGING_SCOPES) expect(s in SCOPES).toBe(true);
    expect(needsMessagingAudience(["openid", "messaging:send"])).toBe(true);
    expect(needsMessagingAudience(["openid", "events:publish"])).toBe(false);
    expect("messaging:manage" in SCOPES).toBe(false);
    expect("messaging:lifecycle" in SCOPES).toBe(false);
  });

  it("normalizes addresses per channel and refuses what is not one", () => {
    expect(normalizeAddress("sms", " +1 (555) 010-0100 ")).toBe("+15550100100");
    expect(normalizeAddress("sms", "5550100")).toBeUndefined();
    expect(normalizeAddress("imessage", "Person@Example.com")).toBe("person@example.com");
    expect(normalizeAddress("imessage", "+15550100100")).toBe("+15550100100");
    expect(normalizeAddress("email", "not-an-address")).toBeUndefined();
    expect(normalizeAddress("telegram", "123456789")).toBe("123456789");
    expect(normalizeAddress("telegram", "@someone")).toBeUndefined();
    expect(maskAddress("+15550100100")).toBe("+15…00");
    expect(maskAddress("person@example.com")).toBe("pe…@example.com");
  });

  it("reads a verification code alone or after /start, and nothing else", () => {
    expect(extractCode("k7q2-xmab")).toBe("K7Q2XMAB");
    expect(extractCode("/start K7Q2XMAB")).toBe("K7Q2XMAB");
    expect(extractCode("my code is K7Q2XMAB")).toBeUndefined();
    expect(extractCode("K7Q2XMA0")).toBeUndefined(); // 0 is not in the alphabet
  });

  it("knows the keywords only as the whole message", () => {
    expect(keywordOf(" stop ")).toBe("stop");
    expect(keywordOf("UNSUBSCRIBE")).toBe("stop");
    expect(keywordOf("start")).toBe("start");
    expect(keywordOf("help")).toBe("help");
    expect(keywordOf("please stop")).toBeUndefined();
    expect(keywordOf("yes")).toBeUndefined();
  });

  it("parses approval replies with a nonce, and nothing looser", () => {
    expect(parseApprovalReply("YES K7Q2XM")).toEqual({ decision: "approve", nonce: "K7Q2XM" });
    expect(parseApprovalReply("deny, k7q2xm.")).toEqual({ decision: "deny", nonce: "K7Q2XM" });
    expect(parseApprovalReply("yes")).toBeUndefined();
    expect(parseApprovalReply("yes please K7Q2XM")).toBeUndefined();
    expect(parseApprovalReply("maybe K7Q2XM")).toBeUndefined();
  });

  it("lets a reply approve only on an authenticated, recently verified channel, for a call marked not sensitive", () => {
    const now = Date.UTC(2026, 11, 8);
    const fresh = now - 86_400_000;
    expect(mayApproveByReply({ channel: "imessage", verifiedAt: fresh }, { sensitive: false }, now)).toBe(true);
    expect(mayApproveByReply({ channel: "imessage", verifiedAt: fresh }, {}, now)).toBe(false);
    expect(mayApproveByReply({ channel: "imessage", verifiedAt: fresh }, { sensitive: true }, now)).toBe(false);
    expect(mayApproveByReply({ channel: "sms", verifiedAt: fresh }, { sensitive: false }, now)).toBe(false);
    expect(mayApproveByReply({ channel: "email", verifiedAt: fresh }, { sensitive: false }, now)).toBe(false);
    expect(mayApproveByReply({ channel: "telegram", verifiedAt: now - 91 * 86_400_000 }, { sensitive: false }, now)).toBe(false);
  });

  it("holds quiet hours in the person's zone, across midnight", () => {
    const q = { start: "22:00", end: "07:00", timeZone: "America/New_York" };
    // 03:00 UTC on 8 December is 22:00 the day before in New York.
    expect(inQuietHours(q, Date.UTC(2026, 11, 8, 3, 0))).toBe(true);
    expect(inQuietHours(q, Date.UTC(2026, 11, 8, 2, 59))).toBe(false);
    expect(inQuietHours(q, Date.UTC(2026, 11, 8, 11, 59))).toBe(true);
    expect(inQuietHours(q, Date.UTC(2026, 11, 8, 12, 0))).toBe(false);
    expect(quietHoursEnd(q, Date.UTC(2026, 11, 8, 5, 30, 12))).toBe(Date.UTC(2026, 11, 8, 12, 0));
    expect(inQuietHours({ ...q, timeZone: "Not/AZone" }, Date.UTC(2026, 11, 8, 23, 0))).toBe(true);
  });

  it("maps the Accounts lifecycle onto what ends here", () => {
    const by = "usr_admin0001";
    expect(messagingLifecycleEffect(ACCOUNTS_EVENT_TYPES.personErased, { org: "org_aaaaaaaa", userId: "usr_alice0001", by })).toEqual({ kind: "erase", userId: "usr_alice0001" });
    expect(messagingLifecycleEffect(ACCOUNTS_EVENT_TYPES.memberRemoved, { org: "org_aaaaaaaa", memberId: "m1", userId: "usr_alice0001", role: "member", reason: "removed", by })).toEqual({
      kind: "member",
      org: "org_aaaaaaaa",
      userId: "usr_alice0001",
    });
    expect(messagingLifecycleEffect(ACCOUNTS_EVENT_TYPES.installationRemoved, { org: "org_aaaaaaaa", appId: MESSAGING_APP, installationId: "i1", by })).toEqual({ kind: "org", org: "org_aaaaaaaa" });
    expect(messagingLifecycleEffect(ACCOUNTS_EVENT_TYPES.installationRemoved, { org: "org_aaaaaaaa", appId: "podium", installationId: "i1", by })).toEqual({ kind: "app", org: "org_aaaaaaaa", appId: "podium" });
    expect(messagingLifecycleEffect(ACCOUNTS_EVENT_TYPES.signingKeyRetired, { kid: "k1" })).toBeUndefined();
    expect(messagingLifecycleEffect(ACCOUNTS_EVENT_TYPES.personErased, { org: "org_aaaaaaaa" })).toBeUndefined();
  });

  it("declares its gateway tools in the policy vocabulary", () => {
    for (const d of messagingToolDeclarations()) expect(ToolPolicyDeclaration.safeParse(d).success, d.name).toBe(true);
    expect(parseDestinationKey("agent:agt_0123456789abcdef")).toEqual({ kind: "agent", id: "agt_0123456789abcdef" });
    expect(parseDestinationKey("app:podium")).toEqual({ kind: "app", id: "podium" });
    expect(parseDestinationKey("person:usr_x")).toBeUndefined();
  });
});
