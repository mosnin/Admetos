// Independent, local review fixture for the Rust quickstart.
// Use the locked application packages from a verified TypeScript starter.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ACCESS_EVENTS } from "@admetos/sdk/lifecycle";
import { checkManifest } from "@admetos/sdk";
import { defineApp } from "@admetos/sdk/app";
import { canonicalJson, ObjectUrn } from "@admetos/contracts";
import * as z from "zod";
import { nativeContract } from "./export.mjs";

const origin = "https://queue.example.org";
const app = defineApp({
  manifest: {
    manifestVersion: 1, id: "queue-watch", name: "Queue Watch",
    description: "Look up the state of a queued task.",
    homepage: origin, publisher: { name: "Queue Watch", url: origin },
    auth: {
      redirectUris: [origin + "/callback"],
      scopes: ["openid", "context:read", "events:subscribe"],
    },
    objects: [{ kind: "task", is: "run", url: origin + "/tasks/{id}" }],
    events: { subscribes: ACCESS_EVENTS.map(filter => ({ filter, endpoint: origin + "/events" })) },
    mcp: { url: origin + "/mcp" },
  },
  tools: {
    status: {
      description: "Read the state and version of one task by its exact URN.",
      policy: { effect: "read", target: { argument: "urn" } },
      scopes: ["context:read"],
      input: z.strictObject({ urn: ObjectUrn }),
      output: z.strictObject({
        urn: ObjectUrn, state: z.enum(["ready", "working", "done"]), version: z.number().int().positive(),
      }),
    },
  },
});

const checked = checkManifest(app.manifest);
assert.equal(checked.ok, true);
assert.deepEqual(checked.manifest, app.manifest);
const document = JSON.parse(nativeContract(app).bytes);
assert.equal(document.manifest.auth.agents, undefined);
assert.equal(document.handlers.length, 1);
assert.equal(document.handlers[0].agents, false);
const canonical = Buffer.from(canonicalJson(document));
const digest = "sha256:" + createHash("sha256").update(canonical).digest("hex");
console.error(process.version, digest, canonical.length);
process.stdout.write(canonical);
