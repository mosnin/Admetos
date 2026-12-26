import { ObjectUrn, OperationKey, RecordReceipt } from "@admetos/contracts";
import { defineApp, z } from "@admetos/sdk/app";
import { ACCESS_EVENTS } from "@admetos/sdk/lifecycle";

// Share this module with callers. Keep handlers, credentials and storage on the server.
const id = "fieldnotes";
const origin = "https://fieldnotes.example.com";
export const webhook = origin + "/events";
const target = { argument: "urn" };
const version = z.number().int().nonnegative();
export const Note = z.strictObject({ text: z.string().min(1).max(4000) });

export const notes = defineApp({
  manifest: {
    manifestVersion: 1, id, name: "Field Notes",
    description: "Read and revise shared workspace notes.",
    homepage: origin, publisher: { name: "Field Notes", url: origin },
    auth: {
      redirectUris: [origin + "/callback"],
      scopes: ["openid", "context:read", "context:write", "events:publish", "events:subscribe"],
      agents: { scopes: ["context:read", "context:write"] },
    },
    mcp: { url: origin + "/mcp" },
    objects: [{ kind: "note", is: "document", url: origin + "/notes/{id}" }],
    events: {
      publishes: [{ type: "com.admetos." + id + ".note.changed" }],
      subscribes: ACCESS_EVENTS.map((filter) => ({ filter, endpoint: webhook })),
    },
  },
  tools: {
    get: {
      description: "Read one note. Version zero means the note has never been written.",
      scopes: ["context:read"], agents: true, policy: { effect: "read", target },
      input: z.strictObject({ urn: ObjectUrn }),
      output: z.strictObject({ version, value: Note.nullable() }),
    },
    save: {
      description: "Save a note at the version you read. Use a new requestId for each new intent.",
      scopes: ["context:write"], agents: true, policy: { effect: "write", target },
      keyArgument: "requestId", acceptsIfMatch: true,
      input: z.strictObject({ urn: ObjectUrn, version, value: Note, requestId: OperationKey }),
      output: RecordReceipt,
    },
    receipt: {
      description: "Check your own save after losing its reply. A missing receipt is inconclusive.",
      scopes: ["context:read"], agents: true, policy: { effect: "read", target },
      input: z.strictObject({ urn: ObjectUrn, requestId: OperationKey }),
      output: z.strictObject({ receipt: RecordReceipt.nullable() }),
    },
  },
});
