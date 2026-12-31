// Native, local Worker fixture. No card, settlement or payment adapter.
import { createLocalJWKSet } from "jose";
import { admetosVerifier } from "@admetos/sdk/auth";
import { BILLING_AUDIENCE } from "@admetos/contracts";
import { createApp } from "../../apps/billing/src/app.js";

export default {
  async fetch(request: Request, env: { DB: D1Database; ISSUER: string; KEYS: string }) {
    const verifier = admetosVerifier({
      issuer: env.ISSUER,
      audience: BILLING_AUDIENCE,
      jwks: createLocalJWKSet(JSON.parse(env.KEYS)),
    });
    return createApp({
      db: env.DB,
      verify: (t) => verifier.verifyAccessToken(t),
      x402: null,
      facilitator: null,
      card: null,
      importApps: [],
      operators: [],
      now: () => Date.UTC(2026, 11, 27),
    }).fetch(request);
  },
};
