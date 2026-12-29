import { ISSUER } from "@admetos/accounts/test/helpers.js";
import inventory from "../../integrations/mcp/inventory.json";
import { AGENT, type world } from "./mcp-products-world.js";
import type { ProbeRole } from "./mcp-invocation-inputs.js";

type World = Awaited<ReturnType<typeof world>>;

export async function identity(w: World, role: ProbeRole) {
  if (role === "agent") return { subject: AGENT.id, token: w.agent };
  const actor = role === "admin" ? w.admin! : w.acme[role];
  // Grant the same scopes to all three people. A missing scope must never
  // accidentally explain a role denial.
  const form = new URLSearchParams({ name: "Local exercise", org: "acme", days: "1", selection: "inherit" });
  for (const scope of new Set(inventory.tools.filter(t => t.audiences.includes("owner")).flatMap(t => t.scopes))) {
    form.append("scope", scope);
  }
  const issued = await actor.browser.fetch("/mcp-keys", {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: form.toString(),
  });
  const token = /value="(amk_[A-Za-z0-9]+)"/.exec(await issued.text())?.[1];
  if (!token) throw Error("Missing local key for " + role);
  return { subject: actor.id, token };
}
