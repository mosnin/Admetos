// Development entry only. Never import this module from server.ts or owner.ts.
import { serveStdioAgent, type StdioChannel } from "@admetos/conformance/stdio";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { formatUrn } from "@admetos/contracts";
import { notes } from "./contract.js";
import { createService, registry } from "./server.js";

export const sample = formatUrn(notes.manifest.id, "note", "welcome");

export function localNotes(channel: StdioChannel, edit = false, modern = false) {
  const writable = edit === true;
  const instructions = "Local test notes for this process only. Use synthetic data. Try get on " + sample + ". " +
    (writable ? "Read before saving. Keep one requestId for each edit and check its receipt after a lost reply."
      : "This session is read only.");
  return serveStdioAgent({
    app: notes, instructions, ...(modern === true ? { mcp: mcp20260728 } : {}),
    scopes: writable ? ["context:read", "context:write"] : ["context:read"],
    open({ issuer, jwks, store, orgId, agentId, mcp }) {
      store.transaction((tx) => {
        registry.install(tx, {
          orgId, accountsId: "ins_stdio0001", expectedRevision: 0, scopes: notes.manifest.auth.scopes,
        });
        if (!registry.admitAgent(tx, orgId, agentId)) throw new Error("Check the local agent declaration");
      });
      return createService({
        issuer, jwks, mcp, store, lookup: () => null,
        permit(_tx, { principal, action }) {
          return principal.kind === "agent" && principal.org.id === orgId && principal.id === agentId &&
            (!action || action.effect === "read" || (writable && action.tool === "save" && action.effect === "write"));
        },
      });
    },
  }, channel);
}
