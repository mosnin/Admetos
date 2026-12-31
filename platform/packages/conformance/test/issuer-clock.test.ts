import { describe, expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import { AGENT_TOKEN_TTL_SECONDS } from "@admetos/contracts";
import { mockIssuer } from "../src/issuer.js";

describe("offline issuer timestamps", () => {
  it("uses a single instant for both ends of a default token lifetime", async () => {
    const fixture = await mockIssuer("https://accounts.example.invalid");
    const input = { audience: "urn:admetos:app:field-notes", scope: "context:read" };
    const original = Date;
    for (const kind of ["agentToken", "accessToken"] as const) {
      const epoch = 1_800_000_000;
      let reads = 0;
      const tick = () => epoch * 1000 + (reads++ ? 1000 : 999);
      // The first millisecond and the next millisecond are in different seconds.
      class BoundaryClock extends original {
        constructor() { super(tick()); }
        static override now() { return tick(); }
      }
      let token: string;
      try {
        vi.stubGlobal("Date", BoundaryClock);
        token = await fixture[kind](input);
      } finally {
        vi.unstubAllGlobals();
      }
      const { iat, exp } = decodeJwt(token);
      expect(iat).toBe(epoch);
      expect(exp).toBe(epoch + (kind === "agentToken" ? AGENT_TOKEN_TTL_SECONDS : 300));
    }
    const override = await fixture.accessToken({ ...input, expiresIn: 12345 });
    expect(decodeJwt(override).exp).toBe(12345);
  });
});
