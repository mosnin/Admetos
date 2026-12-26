import { defineApp, z, type ManifestInput } from "@admetos/sdk/app";
import { ObjectUrn, OperationKey } from "@admetos/contracts";

export const manifest: ManifestInput = {
  manifestVersion: 1, id: "demo", name: "Demo", description: "Shared workspace notes.",
  homepage: "https://demo.example", publisher: { name: "Demo", url: "https://demo.example" },
  auth: {
    redirectUris: ["https://demo.example/cb"],
    scopes: ["openid", "context:read", "context:write", "events:publish", "events:subscribe"],
    agents: { scopes: ["context:read", "context:write"] },
  },
  mcp: { url: "https://demo.example/mcp" },
  objects: [{ kind: "profile", is: "document", url: "https://demo.example/profiles/{id}" }],
  events: {
    publishes: [{ type: "com.admetos.demo.profile.changed" }],
    subscribes: [{ filter: "com.admetos.demo.profile.*", endpoint: "https://demo.example/hook" }],
  },
};
export const urn = "urn:admetos:demo:profile:3642";
const read = {
  description: "Read one record.", policy: { effect: "read", target: { argument: "urn" } },
  scopes: ["context:read"], input: z.strictObject({ urn: ObjectUrn }), agents: true,
  output: z.strictObject({ title: z.string() }),
} as const;
const write = {
  description: "Write one record.", policy: { effect: "write", target: { argument: "urn" } },
  scopes: ["context:write"], agents: true,
  input: z.strictObject({ urn: ObjectUrn, title: z.string(), version: z.number().int().nonnegative() }),
  output: z.strictObject({ version: z.number().int() }),
} as const;

export const app = defineApp({ manifest, tools: {
  read, write: { ...write, acceptsIfMatch: true },
  change: { ...write, keyArgument: "requestId", input: write.input.extend({ requestId: OperationKey }) },
  private: { ...read, agents: false },
  remove: { ...write, policy: { ...write.policy, effect: "destructive" } },
} });
