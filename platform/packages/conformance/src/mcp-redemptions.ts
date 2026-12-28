import { mcpDigest } from "@admetos/contracts";
import type { McpReadRedemptions } from "@admetos/sdk/mcp";
import { race } from "./mcp-commands.js";

export interface McpRedemptionFixture {
  /** Open clients on the same disposable primary. The fixture owns teardown.
   * Independent clients or processes must observe the same claims. */
  open(client: number): McpReadRedemptions | Promise<McpReadRedemptions>;
}

/** Exercise the strict single-use boundary. No bearer, product or business
 * read is involved. Report only counts and which contract check failed. */
export async function verifyMcpReadRedemptions({ open }: McpRedemptionFixture) {
  const format = "admetos.mcp-read-redemptions/v1";
  const contenders = 32;
  let stage = "handles";
  const failed = () => ({ format, ok: false as const, approved: false as const, stage });
  try {
    const clients = await race(open, contenders);
    const nonce = crypto.randomUUID();
    const tickets = await race(i => mcpDigest([format, nonce, i]), contenders + 2);
    const now = Math.floor(Date.now() / 1000);
    const expires = now + 45;
    const one = tickets[0]!, two = tickets[1]!;
    stage = "deadline";
    if (await clients[0]!.redeem(one, now) !== false ||
        await clients[0]!.redeem(two, now + 3600) !== false) return failed();
    stage = "race";
    const first = await race(i => clients[i]!.redeem(one, expires), contenders);
    if (first.filter(v => v === true).length !== 1 || first.filter(v => v === false).length !== contenders - 1) {
      return failed();
    }
    stage = "independent";
    const next = await race(i => clients[i]!.redeem(tickets[i + 2]!, expires), contenders);
    if (!next.every(v => v === true)) return failed();
    stage = "fresh-handle";
    const last = await open(contenders);
    // Lose the acknowledgment of another commitment and retry only here
    // against the local disposable fixture to test durable exclusion.
    if (await last.redeem(two, expires) !== true || await clients[0]!.redeem(two, expires) !== false ||
        await last.redeem(one, expires + 1) !== false) return failed();
    const repeated = await race(i => last.redeem(tickets[i + 2]!, expires), contenders);
    if (!repeated.every(v => v === false) || Date.now() >= expires * 1000) return failed();
    return { format, ok: true as const, approved: false as const, contenders, unique: contenders + 2, repeats: 65 };
  } catch { return failed(); }
}
