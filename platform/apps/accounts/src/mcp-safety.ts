import { canonicalJson, compareMcpBoundaries, McpAgentRequirement, mcpAgentRank, McpBoundary, McpChangeApproval, McpSafety, mcpSafetyRank, relaxesMcpApproval } from "@admetos/contracts";
import { constantTimeEqual, makeSignature } from "better-auth/crypto";
import { fitsEditableBoundary, safetyBoundary, saveBoundary } from "./mcp-boundaries.js";
import { permissionContext } from "./mcp-permissions.js";
import type { Sql } from "./limits.js";
import type { Db } from "./org.js";

/** No catalog, product, policy or signing-key lookup is required to stop
 * access. Resolve the same concrete target as the permissions editor. */
export async function safetyEditor(db: Db, store: Sql, actor: string, sessionId: string, slug: string, choice: string) {
  if (!slug || !choice || choice.length > 300) return;
  const context = await permissionContext(db, store, actor, slug, choice);
  if (!context) return;
  return safetySelection(store, actor, sessionId, choice, { org: context.org, option: context.directory.option });
}

type Context = NonNullable<Awaited<ReturnType<typeof permissionContext>>>;
export async function safetySelection(store: Sql, actor: string, sessionId: string, choice: string,
  { org, option }: { org: Context["org"]; option: Context["directory"]["option"] }) {
  if (!option || option.value !== choice || option.fixedRead) return;
  const selected = await safetyBoundary(store, org.id, actor, option.target, { sessionId, choice });
  if (!selected) return;
  return { actor, sessionId, org, option, selected,
    room: fitsEditableBoundary(option.target, selected.boundary, "pause"),
    reviewRoom: fitsEditableBoundary(option.target, selected.boundary, "review"),
    approvalRoom: fitsEditableBoundary(option.target, selected.boundary) };
}
export type SafetyEditor = NonNullable<Awaited<ReturnType<typeof safetyEditor>>>;

const reviewSeconds = 300;
export const approvalFields = ["changePeople", "changeAdmins", "irreversiblePeople", "irreversibleAdmins"] as const;

function approvalRule(value: string) {
  if (!/^[0-5]{4}$/.test(value)) return;
  if (value === "0000") return null;
  const [p, a, q, b] = Array.from(value, Number);
  const parsed = McpChangeApproval.safeParse({
    ...(p || a ? { changes: { people: p, admins: a } } : {}),
    irreversible: { people: q, admins: b },
  });
  return parsed.data;
}

export async function reviewSafety(e: SafetyEditor, form: URLSearchParams, secret: string) {
  const step = form.get("step");
  const control = form.has("agentReads") ? "agentReads" as const : approvalFields.some(field => form.has(field)) ? "changeApproval" as const :
    form.has("changeReview") ? "changeReview" as const : "safety" as const;
  const names = control === "changeApproval" ? approvalFields : [control];
  const entries = names.map(k => ({ key: k, value: form.get(k) ?? "" }));
  if (control === "changeApproval" && entries.some(entry => entry.value.length !== 1)) return;
  const value = entries.map(entry => entry.value).join("");
  const room = control === "changeApproval" || control === "agentReads" ? e.approvalRoom : control === "changeReview" ? e.reviewRoom : e.room;
  if (!room || !value || (step !== "review" && step !== "apply") ||
      form.get("org") !== e.org.slug || form.get("target") !== e.option.value ||
      form.get("revision") !== String(e.selected.revision)) return;
  const { safety: previous, requireChangeReview: prior, changeApproval: oldApproval, agentReads: oldReads, ...selection } = e.selected.boundary;
  let safety = previous;
  let requireChangeReview = prior;
  let changeApproval = oldApproval;
  let agentReads = oldReads;
  if (control === "agentReads") {
    if (e.option.target.kind !== "agent" || e.option.via?.kind !== "agent") return;
    const next = McpAgentRequirement.safeParse(value);
    if (!next.success && value !== "inherit") return;
    agentReads = next.data;
    if (oldReads === agentReads) return;
  } else if (control === "changeApproval") {
    const next = approvalRule(value);
    if (next === undefined || canonicalJson(oldApproval ?? null) === canonicalJson(next)) return;
    changeApproval = next ?? undefined;
  } else if (control === "changeReview") {
    if (value !== (prior ? "inherit" : "require")) return;
    requireChangeReview = prior ? undefined : true;
  } else {
    const proposed = McpSafety.safeParse(value);
    if (!proposed.success && value !== "normal") return;
    safety = proposed.data;
    if (safety === previous) return;
  }
  const relax = mcpSafetyRank(safety) > mcpSafetyRank(previous) || (!!prior && !requireChangeReview) ||
    relaxesMcpApproval(oldApproval, changeApproval) || mcpAgentRank(agentReads) > mcpAgentRank(oldReads);
  const required = ["org", "target", "revision", ...names, "step"];
  if (step === "apply") required.push("proof", "until", ...(relax ? ["resume"] : []));
  if (form.size !== required.length || !required.every(k => form.getAll(k).length === 1)) return;
  const now = Math.floor(Date.now() / 1000);
  const until = step === "review" ? now + reviewSeconds : Number(form.get("until"));
  if (!Number.isSafeInteger(until) || until <= now || until > now + reviewSeconds) return;
  const boundary = McpBoundary.parse({ ...selection, ...(safety && { safety }), ...(requireChangeReview && { requireChangeReview }),
    ...(changeApproval && { changeApproval }), ...(agentReads && { agentReads }) });
  // Do not publish a guessable digest of a small private selection. The
  // signature also binds the original bytes, identity and exact session.
  const proof = await makeSignature(canonicalJson([
    "admetos.mcp.safety/v3", control, e.actor, e.sessionId, e.org, e.option.value, e.option.target,
    e.option.label, e.option.via, e.selected.witness, e.selected.revision, e.selected.source, value, until,
  ]), secret);
  if (step === "apply" && (String(until) !== form.get("until") || (relax && form.get("resume") !== "yes") ||
      form.get("proof")!.length !== proof.length || !constantTimeEqual(proof, form.get("proof")!))) return;
  return {
    step, control, entries, relax, boundary, proof, until,
    comparison: compareMcpBoundaries(e.option.target.kind, e.selected.boundary, boundary),
  };
}
export type SafetyReview = NonNullable<Awaited<ReturnType<typeof reviewSafety>>>;

export async function applySafety(store: Sql, e: SafetyEditor, review: SafetyReview) {
  if (review.step !== "apply" || review.until <= Math.floor(Date.now() / 1000)) return false;
  const { revision, source, witness } = e.selected;
  return saveBoundary(store, e.org.id, e.actor, e.option.target, revision, review.boundary,
    { source, witness, control: review.control, sessionId: e.sessionId, choice: e.option.value, until: review.until });
}
