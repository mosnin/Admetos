import { WorkerEntrypoint } from "cloudflare:workers";
import { walletOverview, type WalletOverview } from "./console.js";
import type { Env } from "./index.js";

/**
 * The deployed Worker: the HTTP worker from index.ts plus the named
 * entrypoints only other Workers reach. Kept apart so the tests, which run in
 * Node, import index.ts without the `cloudflare:workers` module.
 */
export { default, RateLimitCounter } from "./index.js";

/**
 * The Accounts console's read of one org's wallet (console.ts). A named
 * entrypoint, so it has no URL and only a Worker bound to it can ask;
 * Accounts decides who may see which org.
 */
export class WalletConsole extends WorkerEntrypoint<Env> {
  async overview(orgId: string): Promise<WalletOverview | null> {
    if (typeof orgId !== "string" || !orgId) return null;
    return walletOverview(this.env.DB, orgId, Date.now());
  }
}
