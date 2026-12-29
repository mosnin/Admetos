/** What the bus's webhook signing secrets start with (`whsec_<64 hex>`), shown once at subscription. */
export const WEBHOOK_SECRET_PREFIX = "whsec_";

/** MCP access keys (ADR 0059) have 40 random base62 characters after the prefix. */
export const MCP_ACCESS_KEY_PREFIX = "amk_";
export const MCP_ACCESS_KEY_LENGTH = 40;

/**
 * Every prefix that marks a value as a credential, so anything that records
 * values (span attributes, paths) can refuse them by shape. A
 * credential Admetos or a product mints with a new prefix goes here. Ids are
 * never here (`usr_`, `org_`, `agt_`, `apr_`, `sub_`): they name things and
 * grant nothing.
 */
export const CREDENTIAL_PREFIXES = [
  // Minted by Admetos.
  "adm_", // API keys (API_KEY_PATTERN)
  MCP_ACCESS_KEY_PREFIX, // personal MCP connections
  WEBHOOK_SECRET_PREFIX, // the bus's webhook signing secrets (Stripe's use it too)
  "ds_", // the agent layer's dock session handles (ADR 0027)
  "dc_", // the agent layer's one-time dock codes (ADR 0027)
  "rt_", // refresh tokens, where a server prefixes them (the conformance kit's bus does)
  "at_", // opaque access tokens, likewise
  // Minted by products on Admetos.
  "cua_", // Operate's agent API keys
  // Held by Admetos services and products for vendors they call.
  "sk_", // Stripe secret keys
  "rk_", // Stripe restricted keys
  "sk-", // OpenAI and Anthropic API keys
  "pat_",
  "github_pat_",
  "ghp_",
  "gho_",
  "ghs_",
  "ghu_",
  "ghr_",
  "xoxa-", // Slack tokens
  "xoxb-",
  "xoxe-",
  "xoxp-",
  "xoxr-",
  "xoxs-",
] as const;

/** Whether `value` starts with a known credential prefix (`CREDENTIAL_PREFIXES`), in any letter case. */
export function hasCredentialPrefix(value: string): boolean {
  const v = value.trimStart().toLowerCase();
  return CREDENTIAL_PREFIXES.some((p) => v.startsWith(p));
}
