import { CONNECTIONS_CATALOG, DIRECT_TOOLKITS, type DirectConnector } from "@admetos/contracts";
import { harness } from "../../apps/connections/test/harness.js";
import { getConnection, insertConnection, newId, putGrantStatement, setInstantStatement, setStatusStatement } from "../../apps/connections/src/store.js";

/** Synthetic links for every toolkit. No account, credential or external transport is required. */
export async function connectedCatalog(
  mcpIssuer: NonNullable<Parameters<typeof harness>[0]>["mcpIssuer"],
  orgId: string, createdBy: string, agent: string, exercise?: { direct: string[] },
) {
  const unavailable = (): never => { throw Error("Unplanned provider action"); };
  const connectors = Object.fromEntries(DIRECT_TOOLKITS.map(toolkit => [toolkit, {
    toolkit, begin: unavailable, complete: unavailable, remove: unavailable,
    async execute({ tool }) {
      if (!exercise) return unavailable();
      exercise.direct.push(tool);
      return { ok: true, data: { tool } };
    },
  } satisfies DirectConnector]));
  const h = harness({ mcpIssuer, direct: { connectors, sealer: null } });
  const now = h.state.clock;
  let linear: string | undefined;
  await setInstantStatement(h.d1, orgId, true, createdBy, now).run();
  for (const { slug, kind, via } of CONNECTIONS_CATALOG) {
    if (kind === "instant") continue;
    const id = newId("con");
    if (slug === "linear") linear = id;
    const account = "local:" + id;
    await insertConnection(h.d1, {
      id, orgId, owner: { kind: "org" }, toolkit: slug, provider: via === "direct" ? slug : "composio",
      providerAccountId: account, providerUserId: "fixture", createdBy,
    }, now);
    if (exercise && via !== "direct") h.provider.accounts.set(account, { id: account, toolkit: slug, status: "active", userId: "fixture" });
    await setStatusStatement(h.d1, id, "active", now).run();
    const link = (await getConnection(h.d1, orgId, id))!;
    await putGrantStatement(h.d1, link, { kind: "members" }, createdBy, now).run();
    await putGrantStatement(h.d1, link, { kind: "agent", id: agent }, createdBy, now).run();
  }
  if (!linear) throw Error("Missing Linear fixture");
  if (exercise) h.provider.answers.set("SLACK_FETCH_CONVERSATION_HISTORY", () => ({ ok: true, data: { messages: [] } }));
  else h.provider.execute = unavailable;
  return { ...h, linear };
}
