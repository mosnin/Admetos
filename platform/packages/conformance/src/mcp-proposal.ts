import { McpDefinitionPolicy, mcpDigest } from "@admetos/contracts";
import { stageMcpProduct } from "./mcp-stage.js";
import { upgradeMcpProduct } from "./mcp-release.js";

export type McpProposalCheck = {
  /** The current whole registry and the exact proposed replacement. */
  registry: unknown; candidate: unknown;
  listing: unknown;
  /** Separately retained id of the reviewed proposal. */
  expect: string;
} & (
  | { mode: "stage"; transport: unknown }
  | { mode: "upgrade"; previous: unknown; previousListing: unknown; from: unknown }
);

const reject = (message: string) => ({ ok: false as const, problems: [message] });

/** Recompute the full decision from local evidence. Never trust the
 * submitted report, read a digest out of it, or merge against a new base.
 * The deployment controller must still condition its write on that base. */
export async function verifyMcpProposal(manifest: unknown, options: McpProposalCheck) {
  if (typeof options.expect !== "string" || !/^sha256:[0-9a-f]{64}$/.test(options.expect)) {
    return reject("Supply the reviewed proposal id from an independent record.");
  }
  if (options.mode !== "stage" && options.mode !== "upgrade") return reject("Choose stage or upgrade.");
  const result = options.mode === "stage"
    ? await stageMcpProduct(manifest, options)
    : await upgradeMcpProduct(manifest, options);
  if (!result.ok) return result;
  const { proposalId, baseDigest, candidateDigest, app, release } = result.report;
  if (proposalId !== options.expect) return reject("The current base or product evidence differs from the reviewed proposal.");
  const candidate = McpDefinitionPolicy.safeParse(options.candidate);
  if (!candidate.success || await mcpDigest(candidate.data) !== candidateDigest) {
    return reject("The supplied candidate differs from the reproduced registry.");
  }
  return {
    ok: true as const,
    report: {
      format: "admetos.mcp-proposal-check/v1" as const, app, mode: options.mode,
      proposalId, baseDigest, candidateDigest, releaseId: release.releaseId,
      reproduced: true as const, runtimeChecked: false as const, approved: false as const, applied: false as const,
    },
  };
}
