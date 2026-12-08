import { DEVELOPER_EVENT_TYPES, developerUrn, type DeveloperEventType } from "@admetos/contracts";
import { hmacHex, sha256Hex, timingSafeEqual } from "./crypto.js";

/**
 * Provider webhooks, verified and normalized (ADR 0046). Pure: a raw body and
 * its headers in, one closed outcome out. What comes out is ids, refs and
 * hosts that hold to `DEVELOPER_EVENT_DATA`; nothing else of the payload is
 * read. The connection's URN is added by the service once it knows which
 * connection the delivery is for.
 */
export type Normalized =
  | { kind: "event"; route: Route; deliveryId: string; type: DeveloperEventType; subject: string; data: Record<string, unknown> }
  | { kind: "uninstalled"; route: Route; deliveryId: string }
  | { kind: "ignored"; deliveryId: string };

/** How a delivery finds its connection: the installation, the Vercel team or user, or the connection in the URL. */
export type Route = { by: "account"; providerAccountId: string } | { by: "scope"; scope: string } | { by: "connection" };

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const str = (v: unknown, re: RegExp): string | undefined => (typeof v === "string" && re.test(v) ? v : undefined);
const idStr = (v: unknown): string | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : str(v, /^[0-9]{1,20}$/));

const SHA = /^[0-9a-f]{40}$/;
const REF = /^[A-Za-z0-9._/-]{1,250}$/;
const FULL_NAME = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

// ---- verification -----------------------------------------------------------------

/** GitHub: `X-Hub-Signature-256: sha256=<hex>`, HMAC-SHA256 of the raw body with the app's webhook secret. */
export async function verifyGithub(secret: string, body: Uint8Array<ArrayBuffer>, header: string | undefined): Promise<boolean> {
  if (!header?.startsWith("sha256=")) return false;
  return timingSafeEqual(header.slice(7), await hmacHex("SHA-256", secret, body));
}

/** Vercel: `x-vercel-signature`, hex HMAC-SHA1 of the raw body with the integration's client secret. */
export async function verifyVercel(secret: string, body: Uint8Array<ArrayBuffer>, header: string | undefined): Promise<boolean> {
  if (!header) return false;
  return timingSafeEqual(header, await hmacHex("SHA-1", secret, body));
}

/** Cloudflare: the destination's secret, sent as is in `cf-webhook-auth`. Each connection has its own, derived from a service key. */
export function verifyCloudflare(expected: string, header: string | undefined): boolean {
  return header !== undefined && timingSafeEqual(header, expected);
}

/** The secret a Cloudflare webhook destination for one connection carries. Shown to its managers, never stored. */
export async function cloudflareWebhookSecret(serviceKey: string, connectionId: string): Promise<string> {
  return `adm_whk_${await hmacHex("SHA-256", serviceKey, new TextEncoder().encode(`cloudflare-webhook/${connectionId}`))}`;
}

// ---- normalization ------------------------------------------------------------------

export function normalizeGithub(eventName: string | undefined, deliveryHeader: string | undefined, payload: unknown): Normalized | undefined {
  const deliveryId = str(deliveryHeader, /^[0-9a-f-]{1,64}$/);
  if (!deliveryId) return undefined;
  const p = obj(payload);
  const installation = idStr(obj(p.installation).id);
  if (!installation) return { kind: "ignored", deliveryId };
  const route: Route = { by: "account", providerAccountId: `github:${installation}` };
  if (eventName === "installation") return p.action === "deleted" ? { kind: "uninstalled", route, deliveryId } : { kind: "ignored", deliveryId };
  const r = obj(p.repository);
  const repoId = idStr(r.id);
  const fullName = str(r.full_name, FULL_NAME);
  if (!repoId || !fullName) return { kind: "ignored", deliveryId };
  const repository = { id: repoId, fullName };
  const subject = developerUrn("github", "repository", repoId);
  if (eventName === "push") {
    const ref = str(p.ref, REF);
    const before = str(p.before, SHA);
    const after = str(p.after, SHA);
    if (!ref || !before || !after) return { kind: "ignored", deliveryId };
    return { kind: "event", route, deliveryId, type: DEVELOPER_EVENT_TYPES.githubPush, subject, data: { repository, ref, before, after, forced: p.forced === true, deleted: p.deleted === true, deliveryId } };
  }
  if (eventName === "pull_request") {
    const pr = obj(p.pull_request);
    const number = typeof p.number === "number" && Number.isSafeInteger(p.number) && p.number > 0 ? p.number : undefined;
    const head = str(obj(pr.head).sha, SHA);
    const base = str(obj(pr.base).ref, REF);
    const known = ["opened", "reopened", "synchronize", "closed", "ready_for_review"];
    if (!number || !head || !base || typeof p.action !== "string" || !known.includes(p.action)) return { kind: "ignored", deliveryId };
    const action = p.action === "closed" && pr.merged === true ? "merged" : p.action;
    return { kind: "event", route, deliveryId, type: DEVELOPER_EVENT_TYPES.githubPullRequest, subject, data: { repository, number, action, head, base, deliveryId } };
  }
  if (eventName === "workflow_run" && p.action === "completed") {
    const run = obj(p.workflow_run);
    const runId = idStr(run.id);
    const headSha = str(run.head_sha, SHA);
    const conclusions = ["success", "failure", "cancelled", "timed_out", "skipped", "neutral", "action_required", "stale"];
    if (!runId || !headSha || typeof run.conclusion !== "string" || !conclusions.includes(run.conclusion)) return { kind: "ignored", deliveryId };
    return { kind: "event", route, deliveryId, type: DEVELOPER_EVENT_TYPES.githubWorkflowRun, subject, data: { repository, runId, headSha, conclusion: run.conclusion, deliveryId } };
  }
  return { kind: "ignored", deliveryId };
}

const VERCEL_TYPES: Record<string, DeveloperEventType> = {
  "deployment.created": DEVELOPER_EVENT_TYPES.vercelDeploymentCreated,
  "deployment.ready": DEVELOPER_EVENT_TYPES.vercelDeploymentReady,
  "deployment.error": DEVELOPER_EVENT_TYPES.vercelDeploymentError,
  "deployment.canceled": DEVELOPER_EVENT_TYPES.vercelDeploymentCanceled,
  "deployment.promoted": DEVELOPER_EVENT_TYPES.vercelDeploymentPromoted,
};

export function normalizeVercel(payload: unknown): Normalized | undefined {
  const b = obj(payload);
  const deliveryId = str(b.id, /^[A-Za-z0-9_-]{1,128}$/);
  if (!deliveryId) return undefined;
  const p = obj(b.payload);
  const scope = str(obj(p.team).id, /^team_[A-Za-z0-9]{1,64}$/) ?? str(obj(p.user).id, /^[A-Za-z0-9]{1,64}$/);
  if (b.type === "integration-configuration.removed") {
    const config = str(obj(p.configuration).id, /^icfg_[A-Za-z0-9]{1,64}$/);
    return config ? { kind: "uninstalled", route: { by: "account", providerAccountId: `vercel:${config}` }, deliveryId } : { kind: "ignored", deliveryId };
  }
  const type = typeof b.type === "string" ? VERCEL_TYPES[b.type] : undefined;
  if (!type || !scope) return { kind: "ignored", deliveryId };
  const d = obj(p.deployment);
  const deploymentId = str(d.id, /^dpl_[A-Za-z0-9]{1,64}$/);
  const projectId = str(obj(p.project).id, /^prj_[A-Za-z0-9]{1,64}$/);
  if (!deploymentId || !projectId) return { kind: "ignored", deliveryId };
  const target = p.target === "production" ? "production" : p.target === "staging" ? "staging" : "preview";
  const rawHost = typeof d.url === "string" ? d.url.replace(/^https?:\/\//, "").split("/")[0]!.toLowerCase() : undefined;
  const host = str(rawHost, HOST);
  return {
    kind: "event",
    route: { by: "scope", scope },
    deliveryId,
    type,
    subject: developerUrn("vercel", "deployment", deploymentId),
    data: { deploymentId, projectId, target, ...(host ? { host } : {}), deliveryId },
  };
}

export async function normalizeCloudflare(raw: Uint8Array<ArrayBuffer>, payload: unknown): Promise<Normalized> {
  const deliveryId = `sha256:${await sha256Hex(raw)}`;
  const b = obj(payload);
  const accountId = str(b.account_id, /^[0-9a-f]{32}$/);
  const alertType = str(b.alert_type, /^[a-z][a-z0-9_]{0,99}$/);
  if (!accountId || !alertType) return { kind: "ignored", deliveryId };
  const policyId = str(b.policy_id, /^[A-Za-z0-9-]{1,64}$/);
  const correlationId = str(b.alert_correlation_id, /^[A-Za-z0-9-]{1,64}$/);
  const resolved = b.alert_event === "ALERT_STATE_EVENT_END";
  return {
    kind: "event",
    route: { by: "connection" },
    deliveryId,
    type: resolved ? DEVELOPER_EVENT_TYPES.cloudflareAlertResolved : DEVELOPER_EVENT_TYPES.cloudflareAlertFired,
    subject: developerUrn("cloudflare", "alert", correlationId ?? deliveryId.slice(7, 71)),
    data: { accountId, alertType, ...(policyId ? { policyId } : {}), ...(correlationId ? { correlationId } : {}), deliveryId },
  };
}
