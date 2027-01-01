// The setup ledger: everything setup did, each with the place it can be changed afterwards, because every
// one of them is an ordinary setting. Ported in shape from Chippi's onboarding ledger (the owner's own code,
// lib/onboarding/ledger.ts there), with Admetos's codes. Pure: the fake adapter builds it the way the
// platform will, and the finish screen reads it back.
import type { SetupInput, SetupLedgerEntry, SetupState } from "../../client/types";
import { productName } from "./products";

const list = (names: string[]) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export function setupLedger(input: SetupInput, state: SetupState): SetupLedgerEntry[] {
  const out: SetupLedgerEntry[] = [{ code: "workspace_named", value: input.workspaceName, href: "/org" }];
  if (input.products.length) out.push({ code: "products_installed", value: list(input.products.map(productName)), href: "/connections" });
  if (input.agent && state.agent) out.push({ code: "agent_created", value: state.agent.name, href: `/agents/${encodeURIComponent(state.agent.id)}` });
  if (input.client) out.push({ code: "client_chosen", value: input.client === "claude" ? "Claude" : input.client === "codex" ? "Codex" : "Grok", href: "/connections" });
  if (input.invites.length) out.push({ code: "people_invited", value: input.invites.length === 1 ? input.invites[0]! : `${input.invites.length} people`, href: "/org" });
  return out;
}

/** The ledger as one line each, in the order setup did them. */
export const LEDGER_LINE: Record<SetupLedgerEntry["code"], (value: string) => string> = {
  workspace_named: (v) => `Workspace name saved as ${v}`,
  products_installed: (v) => `Connected ${v}`,
  agent_created: (v) => `Registered ${v}`,
  client_chosen: (v) => `Selected ${v} for this workspace`,
  people_invited: (v) => `Invited ${v}`,
};
