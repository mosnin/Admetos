// Private local test. The binding and issuer here exist only inside Miniflare.
import { createLocalJWKSet } from "jose";
import { admetosVerifier } from "@admetos/sdk/auth";
import { DRIVE_AUDIENCE } from "@admetos/contracts";
import { createApp } from "../../apps/drive/src/app.js";
import { r2BlobStore } from "../../apps/drive/src/blob.js";
import { d1FullText } from "../../apps/drive/src/search.js";

export default {
  async fetch(request: Request, env: { DB: D1Database; FILES: R2Bucket; ISSUER: string; KEYS: string }) {
    const verifier = admetosVerifier({
      issuer: env.ISSUER,
      audience: DRIVE_AUDIENCE,
      jwks: createLocalJWKSet(JSON.parse(env.KEYS)),
    });
    return createApp({
      drive: {
        db: env.DB,
        blobs: r2BlobStore(env.FILES),
        text: d1FullText(env.DB),
        publicUrl: "https://files.example.org",
        urlSecret: "offline-test-only-01234567890123456789",
        now: Date.now,
      },
      verifyAccess: (t) => verifier.verifyAccessToken(t),
      verifyAgent: async () => {
        throw new Error("Only product attachments here");
      },
    }).fetch(request);
  },
};
