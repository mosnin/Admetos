import * as z from "zod";
import { Slug } from "./ids.js";
import { WEB_APP } from "./manifest.js";
import { splitFederatedToolName } from "./mcp-wire.js";
import { MAX_SLUG_LENGTH } from "./placement.js";
import { MandateId, TaintLabel, ToolName } from "./policy.js";
import { OperationKey } from "./records.js";

/** Optional support for carrying a key or source label through admetos_call. */
export const MCP_QUALIFIED_META = "com.admetos/qualified-call";

/**
 * A slash cannot occur in any installed app id. Even if an older gateway
 * receives the request after discovery, it cannot run the plain tool with
 * the wrapper as its input. A version prefix never names an extra app.
 */
export const QUALIFIED_CALL_PREFIX = "v1/";

/** Core tools have their own entry points. A qualified call targets a product. */
export const QualifiedToolName = z.string().refine(name => {
  const parts = splitFederatedToolName(name);
  return !!parts && parts.appId !== WEB_APP && Slug.safeParse(parts.appId).success && ToolName.safeParse(parts.tool).success;
});

/** Keep the input exactly as received, including every JSON object member. */
const Input = z.custom<Record<string, unknown>>(v => v !== null && typeof v === "object" && !Array.isArray(v))
  .meta({ type: "object" });

/** Wire form inside the arguments of admetos_call. Never hash this wrapper as the product's arguments. */
export const QualifiedCallV1 = z.strictObject({
  name: z.string()
    .refine(s => s.startsWith(QUALIFIED_CALL_PREFIX) && QualifiedToolName.safeParse(s.slice(QUALIFIED_CALL_PREFIX.length)).success)
    .meta({
      pattern: `^${QUALIFIED_CALL_PREFIX}[a-z][a-z0-9-]{0,${MAX_SLUG_LENGTH - 2}}[a-z0-9]_[A-Za-z0-9_.-]{1,128}$`,
      not: { pattern: `^${QUALIFIED_CALL_PREFIX}${WEB_APP}_` },
    }),
  arguments: z.strictObject({
    input: Input,
    idempotencyKey: OperationKey.optional(),
    untrusted: TaintLabel.strict().optional(),
  }).refine(s => s.idempotencyKey !== undefined || s.untrusted !== undefined)
    .meta({ anyOf: [{ required: ["idempotencyKey"] }, { required: ["untrusted"] }] }),
  mandate: MandateId.optional(),
});
