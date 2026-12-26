import type { Gateway } from "@admetos/sdk/gateway";
import { notes } from "./contract.js";

/** An agent and a person use the same contract with their own gateway tokens. */
export async function saveNote(client: Gateway, urn: string, text: string, requestId: string) {
  const read = await client.call(notes, "get", { urn });
  if (read.kind !== "result") return read;
  const saved = await client.call(notes, "save", {
    urn, version: read.value.version, value: { text }, requestId,
  }, { untrusted: read.untrusted });
  if (saved.kind !== "indeterminate") return saved;
  // Only a read follows uncertainty. Keep the original intent and key for reconciliation.
  const check = await client.call(notes, "receipt", { urn, requestId });
  return { kind: "reconciliation" as const, saved, check };
}
