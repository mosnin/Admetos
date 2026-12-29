import { PolicyEffect, Slug, ToolName, mcpDigest, splitFederatedToolName } from "@admetos/contracts";
import { inventoryFilter, type GatewayInventoryResult, type GatewayInventoryTool } from "./mcp-inventory.js";
import { record } from "./mcp-wire.js";

export const INVENTORY_BASELINE_BYTES = 4 * 1024 * 1024;
const format = "admetos.inventory-review/v1";
const pin = (value: unknown): value is string => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
const nonce = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const invalid = () => new TypeError("Check the reviewed profile, filter, baseline and signed-in account");

export type GatewayInventoryBaseline = Readonly<{ text: string; digest: string }>;
export type GatewayInventoryReviewInput = {
  signal: AbortSignal;
  /** Host-approved SHA-256 of a public client profile. No credentials. */
  profile: string;
  effect?: PolicyEffect;
  /** Supply the exact private observation and its independently approved digest. */
  baseline?: GatewayInventoryBaseline;
};
export type GatewayInventoryDifference = Readonly<{
  name: string;
  before: PolicyEffect | null;
  after: PolicyEffect | null;
}>;
export type GatewayInventoryReview = Readonly<{
  current: GatewayInventoryResult;
  snapshot: GatewayInventoryBaseline;
  /** Absent for an initial capture. An empty list means identical visible names and effects. */
  differences?: readonly GatewayInventoryDifference[];
}>;

type Identity = { issuer: string; url: string; clientId: string; organization: string; subject: string };

async function digest(text: string) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > INVENTORY_BASELINE_BYTES) throw invalid();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return "sha256:" + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

function encode(profile: string, salt: string, account: string, effect: PolicyEffect | null, rows: readonly GatewayInventoryTool[]) {
  return JSON.stringify({ format, profile, salt, account, effect, tools: rows.map(t => [t.name, t.effect]) }) + "\n";
}

// App order precedes local order. Comparing concatenated spellings alone
// gets prefix-related slugs such as "notes" and "notes-pro" wrong.
function compare(a: GatewayInventoryTool, b: GatewayInventoryTool) {
  if (a.app !== b.app) return a.app < b.app ? -1 : 1;
  return a.name === b.name ? 0 : a.name < b.name ? -1 : 1;
}

async function prepare(input: GatewayInventoryReviewInput) {
  const { signal, profile, effect, baseline } = input;
  const { maxTools } = inventoryFilter({ signal, effect });
  if (!pin(profile) || Object.keys(input).some(k => !["signal", "profile", "effect", "baseline"].includes(k))) throw invalid();
  if (baseline === undefined) return { signal, profile, effect };
  if (!record(baseline) || Object.keys(baseline).length !== 2) throw invalid();
  const { text, digest: expected } = baseline;
  if (typeof text !== "string" || text.length > INVENTORY_BASELINE_BYTES || !pin(expected) || await digest(text) !== expected) throw invalid();
  signal.throwIfAborted();
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw invalid(); }
  if (!record(parsed) || !nonce(parsed.salt) || !pin(parsed.account) ||
      !Array.isArray(parsed.tools) || parsed.tools.length > maxTools) throw invalid();
  const rows: GatewayInventoryTool[] = [];
  let count = 0;
  for (const pair of parsed.tools) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || pair[0].length > 169) throw invalid();
    const parts = splitFederatedToolName(pair[0]);
    const value = PolicyEffect.safeParse(pair[1]);
    if (!parts || parts.appId === "admetos" || !Slug.safeParse(parts.appId).success ||
        !ToolName.safeParse(parts.tool).success || !value.success || (effect && value.data !== effect)) throw invalid();
    const previous = rows.at(-1);
    const row = { app: parts.appId, name: pair[0], effect: value.data };
    count = previous?.app === row.app ? count + 1 : 1;
    if (count > 500 || (previous && compare(previous, row) >= 0)) throw invalid();
    rows.push(row);
  }
  const { salt, account } = parsed;
  if (text !== encode(profile, salt, account, effect ?? null, rows)) throw invalid();
  return { signal, profile, effect, prior: { salt, account, rows } };
}

/** Offline preflight before opening a browser. Repeated inside the
 * session with a private comparison against verified OAuth claims. */
export async function validateInventoryReview(input: GatewayInventoryReviewInput) {
  await prepare(input);
}

function changes(prior: readonly GatewayInventoryTool[], current: readonly GatewayInventoryTool[]) {
  const out: GatewayInventoryDifference[] = [];
  let i = 0, j = 0;
  while (i < prior.length || j < current.length) {
    const a = prior[i], b = current[j];
    const order = !a ? 1 : !b ? -1 : compare(a, b);
    if (order < 0) out.push(Object.freeze({ name: a!.name, before: a!.effect, after: null }));
    else if (order > 0) out.push(Object.freeze({ name: b!.name, before: null, after: b!.effect }));
    else if (a!.effect !== b!.effect) out.push(Object.freeze({ name: a!.name, before: a!.effect, after: b!.effect }));
    if (order <= 0) i++;
    if (order >= 0) j++;
  }
  return Object.freeze(out);
}

/** Only call with identity fields copied from a verified OAuth session.
 * No stable cross-registration identifier or token in the observation. */
export async function reviewInventory(
  input: GatewayInventoryReviewInput, identity: Identity,
  observe: (query: { signal: AbortSignal; effect?: PolicyEffect }) => Promise<GatewayInventoryResult>,
): Promise<GatewayInventoryReview> {
  const { signal, profile, effect, prior } = await prepare(input);
  const salt = prior?.salt ?? crypto.randomUUID();
  const account = await mcpDigest([format, salt, profile, identity]);
  signal.throwIfAborted();
  if (prior && prior.account !== account) throw invalid();
  const current = await observe({ signal, effect });
  const text = encode(profile, salt, account, effect ?? null, current.tools);
  const snapshot = Object.freeze({ text, digest: await digest(text) });
  signal.throwIfAborted();
  return Object.freeze({ current, snapshot, ...(prior && { differences: changes(prior.rows, current.tools) }) });
}
