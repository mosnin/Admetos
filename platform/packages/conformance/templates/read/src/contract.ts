import { ObjectUrn } from "@admetos/contracts";
import { defineApp } from "@admetos/sdk/app";
import type { Gateway, InvokeOptions } from "@admetos/sdk/gateway";
import { ACCESS_EVENTS } from "@admetos/sdk/lifecycle";
import * as z from "zod";

const id = "jobdesk";
const origin = "https://jobdesk.example.com";
export const webhook = origin + "/events";
export const Status = z.strictObject({
  urn: ObjectUrn,
  state: z.enum(["queued", "running", "succeeded", "failed", "canceled"]),
  version: z.number().int().positive(),
});

export const jobs = defineApp({
  manifest: {
    manifestVersion: 1, id, name: "Job Desk",
    description: "Look up the current state of a job.",
    homepage: origin, publisher: { name: "Job Desk", url: origin },
    auth: {
      redirectUris: [origin + "/callback"],
      scopes: ["openid", "context:read", "events:subscribe"],
      agents: { scopes: ["context:read"] },
    },
    objects: [{ kind: "job", is: "run", url: origin + "/jobs/{id}" }],
    events: { subscribes: ACCESS_EVENTS.map(filter => ({ filter, endpoint: webhook })) },
    mcp: { url: origin + "/mcp" },
  },
  tools: {
    status: {
      description: "Read the state and version of one job by its exact URN.",
      policy: { effect: "read", target: { argument: "urn" } },
      scopes: ["context:read"], agents: true,
      input: z.strictObject({ urn: ObjectUrn }), output: Status,
    },
  },
});

// Return the whole outcome, including any untrusted source label or refusal.
export async function readJob(client: Gateway, urn: string, options?: InvokeOptions) {
  const answer = await client.call(jobs, "status", { urn }, options);
  if (answer.kind === "result" && answer.value.urn !== urn) throw new Error("Wrong job");
  return answer;
}
