// Issue approved read credentials against the actual Accounts handlers.
import type { world } from "./mcp-products-world.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";
import { oauthHost } from "../workerd/oauth.js";

export type World = Awaited<ReturnType<typeof world>>;
export const holders = ["key", "oauth", "agent", "pool"] as const;
export type Holder = (typeof holders)[number];
export const names = ["drive_list_files", "drive_search_files"];
export const reads = [{ name: names[0]! }, { name: names[1]!, arguments: { query: "fixture" } }];
export const list = "admetos.read-list/v1 person\ndrive_list_files drive:read\ndrive_search_files drive:read\n";
export const exact = JSON.stringify({ drive_list_files: {}, drive_search_files: { query: "fixture" } });
export const auth = (token: string) => ({ token, signal: AbortSignal.timeout(12_000) });

export async function issue(w: World, kind: Holder | "unmetered", count = 2, listText = list, inputs = exact, issueTogether?: true) {
  if (kind === "agent") return w.mintRead(listText.replace(" person", " agent"), inputs, 120, true, issueTogether);
  if (kind === "oauth") {
    const host = await oauthHost({ async send(_, url, init) { return w.publicIssuer(url, init); } },
      w.acme.owner.browser, "acme", undefined, listText, inputs, undefined, issueTogether);
    return host.current;
  }
  return issueFixedReads("acme", listText, async (p, f) => (await w.submit(p, f)).text(),
    kind === "pool" ? count : undefined, inputs, kind === "key" ? true : undefined, issueTogether);
}
