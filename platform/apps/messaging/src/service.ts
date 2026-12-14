import {
  ADDRESS_FROM_FIRST_MESSAGE,
  APPROVAL_NONCE_LENGTH,
  APPROVAL_NONCE_TTL_SECONDS,
  CALL_APPROVAL_EVENT_TYPES,
  CHANNEL_SENDER_PROOF,
  CONVERSATION_WINDOW_MS,
  CallApprovalRequested,
  MAX_HANDLES_PER_PERSON,
  MESSAGE_RETENTION_MS,
  MESSAGING_EVENT_TYPES,
  QUESTION_NONCE_LENGTH,
  QUESTION_TTL_MS,
  SEND_LIMITS,
  VERIFY_CODE_LENGTH,
  VERIFY_CODE_TTL_SECONDS,
  VERIFY_MAX_ATTEMPTS,
  callApprovalUrn,
  destinationKey,
  extractCode,
  inQuietHours,
  keywordOf,
  mayApproveByReply,
  messagingLifecycleEffect,
  messagingUrn,
  normalizeAddress,
  parseApprovalReply,
  quietHoursEnd,
  knownSecrets,
  scrubText,
  type Destination,
  type HandleView,
  type InboundMessage,
  type InboxMessage,
  type MessageId,
  type DeliveryReceipt,
  type HomeReplyRequest,
  type MessagingChannel,
  type ReplyAction,
  type MessagingLifecycleDelivery,
  type MessagingProvider,
  type QuestionRequest,
  type QuestionView,
  type QuietHours,
  type SendRequest,
  type SendResult,
  type Sender,
} from "@admetos/contracts";
import { createLogger, errorFields, setSpanAttributes } from "@admetos/sdk/trace";
import { faceUrl, isFaceColor } from "./face.js";
import { eventStatement } from "./outbox.js";
import {
  constantTimeEqual,
  consentStatement,
  handleById,
  handleView,
  handlesOf,
  newCode,
  newId,
  sendingHandle,
  settingsOf,
  sha256,
  type HandleRow,
  type MessageRow,
  type PromptRow,
  type QuestionRow,
  type RouteRow,
  type VerificationRow,
} from "./store.js";

const log = createLogger("messaging");

export interface Core {
  db: D1Database;
  /**
   * The configured providers, in order of preference. A channel is served by
   * the first provider that carries it; a handle keeps the provider it last
   * wrote through. Empty: nothing links or sends, and every such call answers
   * `provider_unavailable`.
   */
  providers: readonly MessagingProvider[];
  now: () => number;
  /** Accounts' origin: the Messaging page and the link resolver (`/l/<urn>`) in what the service sends. */
  accountsUrl: string;
  /** The service's own origin, where agents' faces are served (`/v1/faces`). Unset: agents speak without a picture. */
  publicUrl?: string;
  /**
   * The secrets the service holds that a message to this workspace must never
   * carry (ADR 0075): the workspace's installed lines' credentials, then the
   * service's own. Read once per send, inside this service only. Unset: only
   * credential shapes are scrubbed.
   */
  secrets?: (orgId: string) => Promise<readonly string[]>;
  /**
   * Whether the agent layer hosts an agent in a workspace (ADR 0076): a live
   * resident of the `agents` app names it as itself (`same_as`) in the bus's
   * graph, where only that app can describe its residents. The agent layer's
   * routes serve no other agent. Unset: they serve none.
   */
  hosted?: (orgId: string, agentId: string) => Promise<boolean>;
}

export type RefusalStatus = 400 | 403 | 404 | 409 | 422 | 429 | 503;

export class Refused extends Error {
  constructor(
    readonly status: RefusalStatus,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const MINUTE = 60_000;
const DAY = 86_400_000;

// ---- providers --------------------------------------------------------------------

/** The provider for a channel: the named one when it still carries the channel, else the first that does. */
export function providerFor(core: Core, channel: MessagingChannel, name?: string | null): MessagingProvider | undefined {
  if (name) {
    const named = core.providers.find((p) => p.name === name && p.channels().includes(channel));
    if (named) return named;
  }
  return core.providers.find((p) => p.channels().includes(channel));
}

export function channelsOf(core: Core): MessagingChannel[] {
  return [...new Set(core.providers.flatMap((p) => p.channels()))];
}

// ---- what the service says --------------------------------------------------------

/** Every line the service itself sends. Short, plain, and the same on every channel. */
export const COPY = {
  code2: (code: string) => `Your Admetos code is ${code}. Enter it where you started. If that wasn't you, ignore this.`,
  stopped: "You won't get messages here. Reply START to turn them back on.",
  started: "Messages are back on.",
  help: (accounts: string) => `Admetos messages. Reply STOP to turn them off. Settings: ${accounts}/messaging`,
  unrouted: (accounts: string) => `Choose where your messages go: ${accounts}/messaging`,
  promptApprove: (title: string, nonce: string) => `${title}? Reply YES ${nonce} or NO ${nonce}.`,
  promptLink: (title: string, link: string, nonce: string) => `${title}: ${link} To refuse, reply NO ${nonce}.`,
  recorded: (decision: "approve" | "deny") => (decision === "approve" ? "Approved." : "Refused."),
  approveInBrowser: (link: string) => `Approve this one in your browser: ${link}`,
  noSuchPrompt: "That code doesn't match a request. It may have expired.",
  linkFirst: (accounts: string) => `Link your Slack account to Admetos first: ${accounts}/messaging`,
  alreadyDecided: "That request is already decided.",
  question: (name: string, text: string, nonce: string) => `${name} asks: ${text}\nReply to answer (code ${nonce}).`,
  questionAnswered: "Thanks, passed on.",
  questionWhich: "More than one question is open. Start your answer with its code.",
  questionClosed: "That question is closed.",
  homeMoved: "Answered you in a direct message.",
} as const;

// ---- managing (Accounts, for the person at their Messaging page) --------------------

export interface ManageState {
  channels: MessagingChannel[];
  handles: HandleView[];
  quietHours: QuietHours | null;
  defaultOrg: string | null;
  routes: { org: string; destination: string; approvals: boolean }[];
  grants: { org: string; sender: string }[];
}

export async function manageState(core: Core, personId: string): Promise<ManageState> {
  const now = core.now();
  const handles = await handlesOf(core.db, personId);
  const verifications = new Map<string, VerificationRow>();
  if (handles.length) {
    const marks = handles.map(() => "?").join(",");
    const { results } = await core.db.prepare(`SELECT * FROM verifications WHERE handle_id IN (${marks})`).bind(...handles.map((h) => h.id)).all<VerificationRow>();
    for (const v of results) verifications.set(v.handle_id, v);
  }
  const s = await settingsOf(core.db, personId);
  const routes = (await core.db.prepare("SELECT * FROM routes WHERE person_id = ? ORDER BY org_id").bind(personId).all<RouteRow>()).results;
  const grants = (await core.db.prepare("SELECT org_id, sender FROM grants WHERE person_id = ? ORDER BY org_id, sender").bind(personId).all<{ org_id: string; sender: string }>()).results;
  return {
    channels: channelsOf(core),
    handles: handles.map((h) => handleView(h, verifications.get(h.id) ?? null, now)),
    quietHours: s?.quiet_start && s.quiet_end && s.time_zone ? { start: s.quiet_start, end: s.quiet_end, timeZone: s.time_zone } : null,
    defaultOrg: s?.default_org ?? null,
    routes: routes.map((r) => ({ org: r.org_id, destination: r.destination, approvals: r.approvals === 1 })),
    grants: grants.map((g) => ({ org: g.org_id, sender: g.sender })),
  };
}

function providerOrRefuse(core: Core, channel: MessagingChannel): MessagingProvider {
  if (!core.providers.length) throw new Refused(503, "provider_unavailable", "messaging is not configured");
  const p = providerFor(core, channel);
  if (!p) throw new Refused(422, "channel_unavailable", `${channel} is not available`);
  return p;
}

/** Start linking a handle: the code the person sends from it, and where to. */
export async function addHandle(core: Core, personId: string, req: { channel: MessagingChannel; address?: string | undefined }): Promise<HandleView> {
  const provider = providerOrRefuse(core, req.channel);
  let address: string | null = null;
  if (!ADDRESS_FROM_FIRST_MESSAGE.includes(req.channel) || req.address) {
    address = normalizeAddress(req.channel, req.address ?? "") ?? null;
    if (!address) throw new Refused(400, "invalid_address", "that is not an address on this channel");
  }
  const mine = await handlesOf(core.db, personId);
  const same = address ? mine.find((h) => h.channel === req.channel && h.address === address) : undefined;
  if (same?.status === "verified") throw new Refused(409, "already_linked", "that handle is already linked");
  if (!same && mine.length >= MAX_HANDLES_PER_PERSON) throw new Refused(409, "too_many_handles", "remove a handle first");

  const now = core.now();
  const id = same?.id ?? newId("hdl");
  const code1 = newCode(VERIFY_CODE_LENGTH);
  const prepared = await provider.prepare({ channel: req.channel, ...(address ? { address } : {}), key: id }).catch((err: unknown) => {
    log.warn("provider could not prepare a handle", { channel: req.channel, ...errorFields(err) });
    throw new Refused(503, "provider_unavailable", "the provider did not answer");
  });
  const verification = core.db
    .prepare("INSERT OR REPLACE INTO verifications (handle_id, stage, code1_hash, code1, code2_hash, sent_to, attempts, expires_at) VALUES (?, 'send', ?, ?, NULL, ?, 0, ?)")
    .bind(id, await sha256(code1), code1, prepared.to, now + VERIFY_CODE_TTL_SECONDS * 1000);
  const handle = same
    ? core.db.prepare("UPDATE handles SET assignment = COALESCE(?, assignment), updated_at = ? WHERE id = ?").bind(prepared.line ?? null, now, id)
    : core.db
        .prepare("INSERT INTO handles (id, person_id, channel, address, status, provider, assignment, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)")
        .bind(id, personId, req.channel, address, provider.name, prepared.line ?? null, now, now);
  await core.db.batch([handle, verification, consentStatement(core.db, { personId, handleId: id, kind: "link_started", detail: req.channel }, now)]);
  const row = (await handleById(core.db, id))!;
  return handleView(row, { handle_id: id, stage: "send", code1_hash: "", code1, code2_hash: null, sent_to: prepared.to, attempts: 0, expires_at: now + VERIFY_CODE_TTL_SECONDS * 1000 }, now);
}

async function ownHandle(core: Core, personId: string, handleId: string): Promise<HandleRow> {
  const h = await handleById(core.db, handleId);
  if (!h || h.person_id !== personId) throw new Refused(404, "not_found", "no such handle");
  return h;
}

/** The second leg: the code the service sent to the handle, typed on the page. */
export async function confirmHandle(core: Core, personId: string, handleId: string, code: string): Promise<HandleView> {
  const h = await ownHandle(core, personId, handleId);
  if (h.status === "verified") throw new Refused(409, "already_linked", "that handle is already linked");
  const v = await core.db.prepare("SELECT * FROM verifications WHERE handle_id = ?").bind(handleId).first<VerificationRow>();
  const now = core.now();
  if (!v || v.stage !== "confirm" || !v.code2_hash) throw new Refused(409, "not_ready", "send the first code from the handle first");
  if (v.expires_at <= now) throw new Refused(409, "code_expired", "the code expired; start again");
  if (v.attempts >= VERIFY_MAX_ATTEMPTS) throw new Refused(429, "too_many_attempts", "too many tries; start again");
  const typed = extractCode(code);
  if (!typed || !constantTimeEqual(await sha256(typed), v.code2_hash)) {
    await core.db.prepare("UPDATE verifications SET attempts = attempts + 1 WHERE handle_id = ?").bind(handleId).run();
    throw new Refused(400, "wrong_code", "that code is not right");
  }
  const hasPrimary = (await handlesOf(core.db, personId)).some((x) => x.status === "verified" && x.is_primary === 1);
  try {
    await core.db.batch([
      core.db.prepare("UPDATE handles SET status = 'verified', verified_at = ?, is_primary = ?, stopped_at = NULL, updated_at = ? WHERE id = ?").bind(now, hasPrimary ? 0 : 1, now, handleId),
      core.db.prepare("DELETE FROM verifications WHERE handle_id = ?").bind(handleId),
      consentStatement(core.db, { personId, handleId, kind: "verified", detail: h.channel }, now),
    ]);
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) throw new Refused(409, "handle_taken", "that handle is linked to another account");
    throw err;
  }
  return handleView((await handleById(core.db, handleId))!, null, now);
}

export async function removeHandle(core: Core, personId: string, handleId: string): Promise<void> {
  const h = await ownHandle(core, personId, handleId);
  await dropHandles(core, [h]);
  const now = core.now();
  await core.db.batch([consentStatement(core.db, { personId, handleId, kind: "removed", detail: h.channel }, now)]);
  // A removed primary hands primary to the oldest verified handle left.
  const rest = (await handlesOf(core.db, personId)).filter((x) => x.status === "verified");
  if (h.is_primary === 1 && rest.length && !rest.some((x) => x.is_primary === 1)) {
    await core.db.prepare("UPDATE handles SET is_primary = 1, updated_at = ? WHERE id = ?").bind(now, rest[0]!.id).run();
  }
}

/** Delete handles and what hangs off them, and release what the provider assigned. A failed release is logged, never kept. */
async function dropHandles(core: Core, handles: HandleRow[]): Promise<void> {
  if (!handles.length) return;
  const marks = handles.map(() => "?").join(",");
  const ids = handles.map((h) => h.id);
  await core.db.batch([
    core.db.prepare(`DELETE FROM verifications WHERE handle_id IN (${marks})`).bind(...ids),
    core.db.prepare(`DELETE FROM prompts WHERE handle_id IN (${marks})`).bind(...ids),
    core.db.prepare(`DELETE FROM prompt_keys WHERE handle_id IN (${marks})`).bind(...ids),
    core.db.prepare(`DELETE FROM handles WHERE id IN (${marks})`).bind(...ids),
  ]);
  for (const h of handles) {
    const p = h.assignment ? core.providers.find((x) => x.name === h.provider) : undefined;
    if (!p || !h.assignment) continue;
    await p.release({ channel: h.channel, line: h.assignment }).catch((err: unknown) => log.warn("releasing a line failed", { handle: h.id, ...errorFields(err) }));
  }
}

export async function updateHandle(core: Core, personId: string, handleId: string, change: { primary?: true | undefined; approvals?: boolean | undefined }): Promise<HandleView> {
  const h = await ownHandle(core, personId, handleId);
  const now = core.now();
  const stmts: D1PreparedStatement[] = [];
  if (change.primary) {
    if (h.status !== "verified") throw new Refused(409, "not_verified", "verify the handle first");
    stmts.push(core.db.prepare("UPDATE handles SET is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END, updated_at = ? WHERE person_id = ?").bind(handleId, now, personId));
  }
  if (change.approvals !== undefined) {
    stmts.push(core.db.prepare("UPDATE handles SET approvals = ?, updated_at = ? WHERE id = ?").bind(change.approvals ? 1 : 0, now, handleId));
    stmts.push(consentStatement(core.db, { personId, handleId, kind: change.approvals ? "approvals_on" : "approvals_off" }, now));
  }
  if (stmts.length) await core.db.batch(stmts);
  return handleView((await handleById(core.db, handleId))!, null, now);
}

export async function setQuietHours(core: Core, personId: string, q: QuietHours | null): Promise<void> {
  if (q) {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: q.timeZone });
    } catch {
      throw new Refused(400, "invalid_time_zone", "unknown time zone");
    }
  }
  await core.db
    .prepare(
      "INSERT INTO settings (person_id, quiet_start, quiet_end, time_zone, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (person_id) DO UPDATE SET quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, time_zone = excluded.time_zone, updated_at = excluded.updated_at",
    )
    .bind(personId, q?.start ?? null, q?.end ?? null, q?.timeZone ?? null, core.now())
    .run();
}

/** Where messages go in this workspace. The token's org vouches that the person is a member. */
export async function setRoute(core: Core, personId: string, orgId: string, destination: Destination, approvals: boolean): Promise<void> {
  const now = core.now();
  const stmts = [
    core.db
      .prepare(
        "INSERT INTO routes (person_id, org_id, destination, approvals, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (person_id, org_id) DO UPDATE SET destination = excluded.destination, approvals = excluded.approvals, updated_at = excluded.updated_at",
      )
      .bind(personId, orgId, destinationKey(destination), approvals ? 1 : 0, now),
    core.db
      .prepare("INSERT INTO settings (person_id, default_org, updated_at) VALUES (?, ?, ?) ON CONFLICT (person_id) DO UPDATE SET default_org = COALESCE(settings.default_org, excluded.default_org), updated_at = excluded.updated_at")
      .bind(personId, orgId, now),
    consentStatement(core.db, { personId, orgId, kind: "route", detail: `${destinationKey(destination)}${approvals ? " approvals" : ""}` }, now),
  ];
  if (approvals) stmts.push(core.db.prepare("INSERT OR IGNORE INTO consumers (org_id, created_at) VALUES (?, ?)").bind(orgId, now));
  await core.db.batch(stmts);
}

export async function clearRoute(core: Core, personId: string, orgId: string): Promise<void> {
  const now = core.now();
  await core.db.batch([
    core.db.prepare("DELETE FROM routes WHERE person_id = ? AND org_id = ?").bind(personId, orgId),
    core.db.prepare("UPDATE settings SET default_org = NULL, updated_at = ? WHERE person_id = ? AND default_org = ?").bind(now, personId, orgId),
    consentStatement(core.db, { personId, orgId, kind: "route_cleared" }, now),
  ]);
}

export async function setDefaultOrg(core: Core, personId: string, orgId: string): Promise<void> {
  const route = await core.db.prepare("SELECT 1 AS ok FROM routes WHERE person_id = ? AND org_id = ?").bind(personId, orgId).first();
  if (!route) throw new Refused(409, "not_routed", "choose where messages go in that workspace first");
  await core.db.prepare("UPDATE settings SET default_org = ?, updated_at = ? WHERE person_id = ?").bind(orgId, core.now(), personId).run();
}

export async function grantSender(core: Core, personId: string, orgId: string, sender: Destination, allowed: boolean): Promise<void> {
  const now = core.now();
  const key = destinationKey(sender);
  await core.db.batch([
    allowed
      ? core.db.prepare("INSERT OR IGNORE INTO grants (person_id, org_id, sender, created_at) VALUES (?, ?, ?, ?)").bind(personId, orgId, key, now)
      : core.db.prepare("DELETE FROM grants WHERE person_id = ? AND org_id = ? AND sender = ?").bind(personId, orgId, key),
    consentStatement(core.db, { personId, orgId, kind: allowed ? "grant" : "ungrant", detail: key }, now),
  ]);
}

// ---- inbound ------------------------------------------------------------------------

/**
 * Answer on the handle, in the conversation it wrote in. A stopped handle
 * gets nothing but what `force` sends: the confirmation of STOP, and HELP.
 */
async function reply(
  core: Core,
  h: { channel: MessagingChannel; address: string | null; provider?: string | null; conversation?: string | null; line?: string | null; stopped_at?: number | null },
  text: string,
  key: string,
  opts: { replyTo?: string; force?: boolean; actions?: readonly ReplyAction[]; private?: boolean } = {},
): Promise<void> {
  const provider = providerFor(core, h.channel, h.provider);
  if (!provider || !h.address || (h.stopped_at && !opts.force)) return;
  const { replyTo, actions } = opts;
  // Something for the person alone (an approval prompt) never goes into a shared thread.
  const conversation = h.conversation && !(opts.private && provider.isThread?.(h.conversation)) ? h.conversation : undefined;
  await provider
    .send({
      channel: h.channel,
      to: h.address,
      text,
      key,
      ...(conversation ? { conversation } : {}),
      ...(h.line ? { line: h.line } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(actions?.length ? { actions } : {}),
    })
    .catch((err: unknown) => log.warn("a reply failed", { channel: h.channel, ...errorFields(err) }));
}

export type InboundOutcome = "duplicate" | "ignored" | "code" | "keyword" | "answer" | "routed" | "unrouted";

/**
 * Handle verified deliveries from a provider (`via`: its name, so answers go
 * back through it). Each delivery once, whatever the provider retries.
 */
export async function receive(core: Core, messages: InboundMessage[], via?: string): Promise<InboundOutcome[]> {
  const out: InboundOutcome[] = [];
  for (const m of messages) {
    const fresh = await core.db.prepare("INSERT OR IGNORE INTO deliveries (id, at) VALUES (?, ?)").bind(m.deliveryId, core.now()).run();
    if (!fresh.meta.changes) {
      out.push("duplicate");
      continue;
    }
    try {
      out.push(await receiveOne(core, m, via ?? providerFor(core, m.channel)?.name ?? null));
    } catch (err) {
      // Let the provider retry: forget the delivery so its next attempt is not a duplicate.
      await core.db.prepare("DELETE FROM deliveries WHERE id = ?").bind(m.deliveryId).run();
      throw err;
    }
  }
  return out;
}

async function receiveOne(core: Core, m: InboundMessage, via: string | null): Promise<InboundOutcome> {
  // Only a person's own message counts; another agent's never does.
  if (m.senderKind !== "human") return "ignored";
  const now = core.now();
  if (m.ambient) {
    // A reply in the thread of a question this person was asked (ADR 0071) answers it, under the same sender checks
    // as ambient chatter; anything else stays ambient.
    if (await answerAmbient(core, m, via, now)) return "answer";
    return receiveAmbient(core, m, via, now);
  }
  const code = extractCode(m.text);
  if (code && (await firstLeg(core, m, code, via))) return "code";

  const h = await core.db.prepare("SELECT * FROM handles WHERE channel = ? AND address = ? AND status = 'verified'").bind(m.channel, m.from).first<HandleRow>();
  // Unverified senders are never taken as anyone: no answer, no record of the text.
  if (!h) {
    log.info("message from an unlinked sender", { channel: m.channel });
    return "ignored";
  }
  await core.db
    .prepare("UPDATE handles SET provider = COALESCE(?, provider), conversation = ?, line = ?, last_inbound_at = ?, updated_at = ? WHERE id = ?")
    .bind(via, m.conversation, m.line, now, now, h.id)
    .run();
  const here = { ...h, provider: via ?? h.provider, conversation: m.conversation, line: m.line };

  const keyword = keywordOf(m.text);
  if (keyword) {
    if (keyword === "stop") {
      await core.db.batch([
        core.db.prepare("UPDATE handles SET stopped_at = ?, updated_at = ? WHERE id = ?").bind(now, now, h.id),
        consentStatement(core.db, { personId: h.person_id, handleId: h.id, kind: "stop", detail: h.channel }, now),
      ]);
      // The one message a stopped handle gets: the confirmation carriers require.
      await reply(core, here, COPY.stopped, `stop:${m.deliveryId}`, { force: true });
    } else if (keyword === "start") {
      await core.db.batch([
        core.db.prepare("UPDATE handles SET stopped_at = NULL, updated_at = ? WHERE id = ?").bind(now, h.id),
        consentStatement(core.db, { personId: h.person_id, handleId: h.id, kind: "start", detail: h.channel }, now),
      ]);
      await reply(core, { ...here, stopped_at: null }, COPY.started, `start:${m.deliveryId}`);
    } else {
      await reply(core, here, COPY.help(core.accountsUrl), `help:${m.deliveryId}`, { force: true });
    }
    return "keyword";
  }

  const answer = parseApprovalReply(m.text);
  if (answer) {
    await answerPrompt(core, here, m, answer);
    return "answer";
  }

  // Email senders are a header anyone can write: email carries answers that refuse, never messages.
  const proof = CHANNEL_SENDER_PROOF[m.channel];
  if (proof === "none") return "ignored";

  // An answer to a question an agent asked on this handle (ADR 0071) goes to that question, once.
  if (await answerQuestion(core, here, m, now)) return "answer";

  const route = await routeFor(core, h, now, { provider: via, line: m.line });
  if (!route) {
    await reply(core, here, COPY.unrouted(core.accountsUrl), `unrouted:${m.deliveryId}`);
    return "unrouted";
  }
  const party = (await addressedTo(core, route.org_id, m, via)) ?? route.destination;
  await record(core, h, m, route.org_id, party, now);
  return "routed";
}

/** Store a message from a person for a party, and say it arrived. */
async function record(core: Core, h: HandleRow, m: InboundMessage, orgId: string, party: string, now: number): Promise<void> {
  const id = newId("msg");
  await core.db.batch([
    core.db
      .prepare("INSERT INTO messages (id, direction, person_id, org_id, handle_id, channel, party, text, status, provider_message_id, conversation, created_at) VALUES (?, 'in', ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?)")
      .bind(id, h.person_id, orgId, h.id, m.channel, party, m.text, m.providerMessageId, m.conversation, now),
    eventStatement(core.db, { orgId, type: MESSAGING_EVENT_TYPES.received, subject: messagingUrn("message", id), data: { person: h.person_id, message: id, channel: m.channel, destination: party } }, now),
  ]);
}

/**
 * Whom a message is for when it says so itself (ADR 0066): an agent it names
 * as `@Name`, else whoever started the thread it answers in. Undefined: the
 * person's chosen destination.
 */
async function addressedTo(core: Core, orgId: string, m: InboundMessage, via: string | null): Promise<string | undefined> {
  const named = await mentionedAgent(core, orgId, m.text);
  if (named) return named;
  const provider = via ? core.providers.find((p) => p.name === via) : undefined;
  if (!provider?.isThread?.(m.conversation)) return undefined;
  return threadOwner(core, orgId, provider.name, m.conversation);
}

/** The agent of the workspace a text names as `@Name` first. Longer names win where one is the start of another. */
export async function mentionedAgent(core: Core, orgId: string, text: string): Promise<string | undefined> {
  if (!text.includes("@")) return undefined;
  // In a stable order: two agents with one name resolve to the same one every time (the smaller id).
  const { results } = await core.db.prepare("SELECT agent_id, name FROM agents WHERE org_id = ? ORDER BY agent_id LIMIT 500").bind(orgId).all<{ agent_id: string; name: string }>();
  const lower = text.toLowerCase();
  let best: { at: number; len: number; id: string } | undefined;
  for (const a of results) {
    const needle = `@${a.name.toLowerCase()}`;
    let at = lower.indexOf(needle);
    while (at >= 0) {
      const before = at === 0 ? "" : lower[at - 1]!;
      const after = lower[at + needle.length] ?? "";
      if (!/[\p{L}\p{N}_]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after)) break;
      at = lower.indexOf(needle, at + 1);
    }
    if (at < 0) continue;
    if (!best || at < best.at || (at === best.at && needle.length > best.len)) best = { at, len: needle.length, id: a.agent_id };
  }
  return best ? `agent:${best.id}` : undefined;
}

/** Who started a thread in a workspace: the party of its first message, or of the message it hangs under. */
async function threadOwner(core: Core, orgId: string, provider: string, conversation: string): Promise<string | undefined> {
  const row = await core.db
    .prepare("SELECT party FROM messages WHERE org_id = ? AND (conversation = ? OR (direction = 'out' AND provider = ? AND provider_message_id = ?)) ORDER BY created_at, rowid LIMIT 1")
    .bind(orgId, conversation, provider, conversation)
    .first<{ party: string }>();
  return row?.party;
}

/**
 * Something said near the app rather than to it (a Slack channel message
 * without a mention of the bot). It is taken only from a linked person, only
 * where a workspace routes them, and only when it names an agent or answers
 * in a thread someone started through the service. Anything else is dropped
 * without a trace and without an answer: no codes, no keywords, no help.
 */
async function answerAmbient(core: Core, m: InboundMessage, via: string | null, now: number): Promise<boolean> {
  if (!m.conversation || CHANNEL_SENDER_PROOF[m.channel] === "none") return false;
  const h = await core.db.prepare("SELECT * FROM handles WHERE channel = ? AND address = ? AND status = 'verified'").bind(m.channel, m.from).first<HandleRow>();
  if (!h || h.stopped_at) return false;
  if (!(await routeFor(core, h, now, { provider: via, line: m.line }))) return false;
  return answerQuestion(core, { ...h, provider: via ?? h.provider, conversation: m.conversation, line: m.line }, m, now, { thread: m.conversation });
}

async function receiveAmbient(core: Core, m: InboundMessage, via: string | null, now: number): Promise<InboundOutcome> {
  const h = await core.db.prepare("SELECT * FROM handles WHERE channel = ? AND address = ? AND status = 'verified'").bind(m.channel, m.from).first<HandleRow>();
  if (!h || h.stopped_at) return "ignored";
  if (CHANNEL_SENDER_PROOF[m.channel] === "none") return "ignored";
  const route = await routeFor(core, h, now, { provider: via, line: m.line });
  if (!route) return "ignored";
  const party = await addressedTo(core, route.org_id, m, via);
  if (!party) return "ignored";
  await core.db.prepare("UPDATE handles SET provider = COALESCE(?, provider), line = ?, last_inbound_at = ?, updated_at = ? WHERE id = ?").bind(via, m.line, now, now, h.id).run();
  await record(core, h, m, route.org_id, party, now);
  return "routed";
}

/** The first leg of a proof: the person sent the page's code from the handle. Answers with the second code. */
async function firstLeg(core: Core, m: InboundMessage, code: string, via: string | null): Promise<boolean> {
  const now = core.now();
  const v = await core.db
    .prepare("SELECT v.* FROM verifications v JOIN handles h ON h.id = v.handle_id WHERE v.code1_hash = ? AND v.stage = 'send' AND v.expires_at > ? AND h.channel = ? AND (h.address IS NULL OR h.address = ?)")
    .bind(await sha256(code), now, m.channel, m.from)
    .first<VerificationRow>();
  if (!v) return false;
  const code2 = newCode(VERIFY_CODE_LENGTH);
  await core.db.batch([
    core.db
      .prepare("UPDATE handles SET address = ?, provider = COALESCE(?, provider), conversation = ?, line = ?, last_inbound_at = ?, updated_at = ? WHERE id = ?")
      .bind(m.from, via, m.conversation, m.line, now, now, v.handle_id),
    core.db
      .prepare("UPDATE verifications SET stage = 'confirm', code2_hash = ?, attempts = 0, expires_at = ? WHERE handle_id = ?")
      .bind(await sha256(code2), now + VERIFY_CODE_TTL_SECONDS * 1000, v.handle_id),
  ]).catch((err: unknown) => {
    // Another pending claim by the same person on that address: leave this one waiting.
    if (/UNIQUE/i.test(String(err))) return;
    throw err;
  });
  await reply(core, { channel: m.channel, address: m.from, provider: via, conversation: m.conversation, line: m.line }, COPY.code2(code2), `verify:${v.handle_id}:${m.deliveryId}`, { replyTo: m.providerMessageId });
  return true;
}

/**
 * Which workspace a message from a handle goes to. A line that belongs to one
 * workspace (a Slack workspace installed for it) decides alone: there it goes,
 * or nowhere. Otherwise the workspace that last wrote to the handle in this
 * conversation, else the person's default, else their only one.
 */
async function routeFor(core: Core, h: HandleRow, now: number, at: { provider: string | null; line: string }): Promise<RouteRow | null> {
  const routes = (await core.db.prepare("SELECT * FROM routes WHERE person_id = ?").bind(h.person_id).all<RouteRow>()).results;
  if (at.provider) {
    const bound = await core.db.prepare("SELECT org_id FROM installs WHERE provider = ? AND line = ?").bind(at.provider, at.line).first<{ org_id: string }>();
    if (bound) return routes.find((r) => r.org_id === bound.org_id) ?? null;
  }
  if (!routes.length) return null;
  const last = await core.db
    .prepare("SELECT org_id FROM messages WHERE handle_id = ? AND direction = 'out' AND status = 'sent' AND created_at > ? ORDER BY created_at DESC LIMIT 1")
    .bind(h.id, now - CONVERSATION_WINDOW_MS)
    .first<{ org_id: string }>();
  const settings = await settingsOf(core.db, h.person_id);
  return routes.find((r) => r.org_id === last?.org_id) ?? routes.find((r) => r.org_id === settings?.default_org) ?? (routes.length === 1 ? routes[0]! : null);
}

async function answerPrompt(core: Core, h: HandleRow, m: InboundMessage, answer: { decision: "approve" | "deny"; nonce: string }): Promise<void> {
  const now = core.now();
  // Bound to the handle: a nonce quoted from any other handle matches nothing.
  // A prompt's own nonce, or one a Slack list drew for this handle (prompt_keys): either answers the prompt once.
  const hash = await sha256(answer.nonce);
  const own = await core.db.prepare("SELECT * FROM prompts WHERE handle_id = ? AND nonce_hash = ?").bind(h.id, hash).first<PromptRow>();
  const drawn = own
    ? null
    : await core.db
        .prepare("SELECT p.*, k.may_approve AS key_may_approve, k.expires_at AS key_expires_at FROM prompt_keys k JOIN prompts p ON p.id = k.prompt_id WHERE k.handle_id = ? AND k.nonce_hash = ?")
        .bind(h.id, hash)
        .first<PromptRow & { key_may_approve: number; key_expires_at: number }>();
  const p = own ?? drawn;
  const key = `answer:${m.deliveryId}`;
  if (!p || p.expires_at <= now || (drawn && drawn.key_expires_at <= now)) return reply(core, h, COPY.noSuchPrompt, key);
  if (p.answered_at || p.closed_at) return reply(core, h, COPY.alreadyDecided, key);
  const link = `${core.accountsUrl}/l/${encodeURIComponent(callApprovalUrn(p.approval))}`;
  const may = drawn ? drawn.key_may_approve : p.may_approve;
  if (answer.decision === "approve" && may !== 1) return reply(core, h, COPY.approveInBrowser(link), key);
  const claimed = await core.db.prepare("UPDATE prompts SET answered_at = ?, decision = ? WHERE id = ? AND answered_at IS NULL AND closed_at IS NULL").bind(now, answer.decision, p.id).run();
  if (!claimed.meta.changes) return reply(core, h, COPY.alreadyDecided, key);
  await core.db.batch([
    eventStatement(
      core.db,
      { orgId: p.org_id, type: MESSAGING_EVENT_TYPES.approvalAnswered, subject: callApprovalUrn(p.approval), data: { person: p.person_id, decision: answer.decision, channel: h.channel, handleVerifiedAt: new Date(h.verified_at ?? 0).toISOString() } },
      now,
    ),
    consentStatement(core.db, { personId: p.person_id, handleId: h.id, orgId: p.org_id, kind: "answered", detail: answer.decision }, now),
  ]);
  await reply(core, h, COPY.recorded(answer.decision), key);
}

// ---- sending ------------------------------------------------------------------------

function senderKey(s: Sender): string {
  return `${s.kind}:${s.id}`;
}

function resultOf(r: MessageRow): SendResult {
  return {
    id: r.id as SendResult["id"],
    status: r.status as SendResult["status"],
    ...(r.reason ? { reason: r.reason as SendResult["reason"] } : {}),
    ...(r.status === "deferred" && r.send_after ? { sendAfter: r.send_after } : {}),
  };
}

/**
 * Whether the person chose this sender in this workspace: their messages go
 * to it, they allowed it to write, or they wrote to it themselves (named it,
 * or answered in its thread) within the conversation window.
 */
async function permitted(core: Core, personId: string, orgId: string, sender: string): Promise<boolean> {
  const route = await core.db.prepare("SELECT destination FROM routes WHERE person_id = ? AND org_id = ?").bind(personId, orgId).first<{ destination: string }>();
  if (route?.destination === sender) return true;
  if (await core.db.prepare("SELECT 1 AS ok FROM grants WHERE person_id = ? AND org_id = ? AND sender = ?").bind(personId, orgId, sender).first()) return true;
  return !!(await core.db
    .prepare("SELECT 1 AS ok FROM messages WHERE person_id = ? AND org_id = ? AND party = ? AND direction = 'in' AND created_at > ? LIMIT 1")
    .bind(personId, orgId, sender, core.now() - CONVERSATION_WINDOW_MS)
    .first());
}

/** One send API for agents and products: consent, opt-out, limits and quiet hours, then the provider. */
export async function send(
  core: Core,
  orgId: string,
  sender: Sender,
  req: SendRequest,
  opts: { link?: (id: string, refused: string | null) => D1PreparedStatement[]; home?: "clean" | "untrusted" } = {},
): Promise<SendResult> {
  const party = senderKey(sender);
  const existing = await core.db.prepare("SELECT * FROM messages WHERE org_id = ? AND party = ? AND idempotency_key = ?").bind(orgId, party, req.idempotencyKey).first<MessageRow>();
  if (existing) return resultOf(existing);
  // What an agent or app sends never carries a secret the service holds or anything shaped like a credential
  // (ADR 0075). It still goes, redacted, and is stored that way; the count is recorded, never what was replaced.
  req = { ...req, text: await scrubOutbound(core, orgId, party, req.text) };

  const now = core.now();
  const id = newId("msg");
  const record = async (status: "refused" | "deferred" | "queued", fields: { reason?: string; handle?: HandleRow; sendAfter?: number }) => {
    const row = core.db
      .prepare(
        "INSERT INTO messages (id, direction, person_id, org_id, handle_id, channel, party, text, status, reason, idempotency_key, reply_to, send_after, home, created_at) VALUES (?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(id, req.person, orgId, fields.handle?.id ?? null, fields.handle?.channel ?? null, party, status === "refused" ? null : req.text, status, fields.reason ?? null, req.idempotencyKey, req.replyTo ?? null, fields.sendAfter ?? null, opts.home ?? null, now);
    // `link`: what else records this message in the same batch (a question's link to it, ADR 0071, and a refused
    // question's settlement), before it is sent.
    const stmts = [row, ...(opts.link?.(id, status === "refused" ? (fields.reason ?? "refused") : null) ?? [])];
    if (status === "refused") stmts.push(sentEvent(core, { id, orgId, personId: req.person, party, status, reason: fields.reason ?? null, channel: null }, now));
    try {
      await core.db.batch(stmts);
    } catch (err) {
      // A concurrent send with the same key won: answer what it recorded.
      if (/UNIQUE/i.test(String(err))) {
        const won = await core.db.prepare("SELECT * FROM messages WHERE org_id = ? AND party = ? AND idempotency_key = ?").bind(orgId, party, req.idempotencyKey).first<MessageRow>();
        if (won) return resultOf(won);
      }
      throw err;
    }
    return undefined;
  };
  const refuse = async (reason: string) => (await record("refused", { reason })) ?? { id: id as SendResult["id"], status: "refused" as const, reason: reason as SendResult["reason"] };

  if (!(await permitted(core, req.person, orgId, party))) return refuse("not_permitted");
  const { handle, anyVerified } = await sendingHandle(core.db, req.person);
  if (!handle) return refuse(anyVerified ? "opted_out" : "no_handle");
  if (!providerFor(core, handle.channel, handle.provider)) return refuse("provider_unavailable");

  const counts = await core.db
    .prepare(
      "SELECT SUM(CASE WHEN party = ? AND created_at > ? THEN 1 ELSE 0 END) AS sender_hour, COUNT(*) AS person_day FROM messages WHERE person_id = ? AND direction = 'out' AND status IN ('sent', 'deferred', 'queued') AND created_at > ?",
    )
    .bind(party, now - 60 * MINUTE, req.person, now - DAY)
    .first<{ sender_hour: number | null; person_day: number }>();
  if ((counts?.sender_hour ?? 0) >= SEND_LIMITS.perSenderPerHour || (counts?.person_day ?? 0) >= SEND_LIMITS.perPersonPerDay) return refuse("rate_limited");

  const s = await settingsOf(core.db, req.person);
  const quiet = s?.quiet_start && s.quiet_end && s.time_zone ? { start: s.quiet_start, end: s.quiet_end, timeZone: s.time_zone } : null;
  const answering = !!req.replyTo && !!handle.last_inbound_at && now - handle.last_inbound_at <= CONVERSATION_WINDOW_MS;
  if (quiet && !answering && inQuietHours(quiet, now)) {
    const sendAfter = quietHoursEnd(quiet, now);
    return (await record("deferred", { handle, sendAfter })) ?? { id: id as SendResult["id"], status: "deferred", sendAfter };
  }
  const raced = await record("queued", { handle });
  if (raced) return raced;
  return deliver(core, id);
}

/** An outbound message's text, scrubbed of the workspace's and the service's secrets and of credential shapes (ADR 0075). */
async function scrubOutbound(core: Core, orgId: string, party: string, text: string): Promise<string> {
  const r = scrubText(text, knownSecrets((await core.secrets?.(orgId)) ?? []));
  if (r.count) {
    setSpanAttributes({ "admetos.scrubbed": r.count });
    log.info("an outbound message was scrubbed", { orgId, sender: party, count: r.count });
  }
  return r.value;
}

function sentEvent(core: Core, m: { id: string; orgId: string; personId: string; party: string; status: string; reason: string | null; channel: string | null }, now: number): D1PreparedStatement {
  return eventStatement(
    core.db,
    {
      orgId: m.orgId,
      type: MESSAGING_EVENT_TYPES.sent,
      subject: messagingUrn("message", m.id),
      data: { person: m.personId, message: m.id, sender: m.party, status: m.status, ...(m.channel ? { channel: m.channel } : {}), ...(m.reason ? { reason: m.reason } : {}) },
    },
    now,
  );
}

/** Send one queued or due message through the provider. The text is dropped once it went. */
async function deliver(core: Core, id: string): Promise<SendResult> {
  const now = core.now();
  const m = (await core.db.prepare("SELECT * FROM messages WHERE id = ?").bind(id).first<MessageRow>())!;
  // Whatever changed since it was accepted (STOP, a removed handle, a withdrawn choice) holds now.
  const fail = async (status: "refused" | "failed", reason: string) => {
    const q = await core.db.prepare("SELECT * FROM questions WHERE message_id = ? AND status = 'open'").bind(id).first<QuestionRow>();
    await core.db.batch([
      core.db.prepare("UPDATE messages SET status = ?, reason = ?, text = NULL WHERE id = ?").bind(status, reason, id),
      sentEvent(core, { id, orgId: m.org_id, personId: m.person_id, party: m.party, status, reason, channel: m.channel }, now),
      ...(q ? unsent(core, q, id, reason, now) : []),
    ]);
    return { id: id as SendResult["id"], status, reason: reason as SendResult["reason"] };
  };
  // A question's message whose question can no longer be answered (closed, expired, its asker gone) is not sent.
  const asked = await core.db.prepare("SELECT status, expires_at FROM questions WHERE message_id = ?").bind(id).first<{ status: string; expires_at: number }>();
  if (asked && (asked.status !== "open" || asked.expires_at <= now)) return fail("refused", "withdrawn");
  if (!(await permitted(core, m.person_id, m.org_id, m.party))) return fail("refused", "not_permitted");
  const { handle, anyVerified } = await sendingHandle(core.db, m.person_id);
  if (!handle) return fail("refused", anyVerified ? "opted_out" : "no_handle");
  const provider = providerFor(core, handle.channel, handle.provider);
  if (!provider) return fail("failed", "provider_unavailable");
  const answered = m.reply_to
    ? await core.db.prepare("SELECT provider_message_id, conversation, handle_id FROM messages WHERE id = ? AND person_id = ?").bind(m.reply_to, m.person_id).first<{ provider_message_id: string | null; conversation: string | null; handle_id: string | null }>()
    : null;
  const usual = await conversationFor(core, provider, handle, m, answered);
  // A resident's home reply (ADR 0076) goes only where the person alone is with the line. Asked in a channel or a
  // group, it answers in a direct message instead, whatever the turn read; nothing it wrote lands in the shared space.
  const moved = m.home && usual && !isDirect(provider, usual) ? usual : undefined;
  const conversation = moved ? await directConversation(core, provider, handle) : usual;
  const replyTo = moved ? undefined : answered?.provider_message_id;
  const speaker = await speakerFor(core, m.org_id, m.party);
  // Where it goes is recorded before the provider is called, so a reply heard in that thread while the send is still
  // in flight can find it (a question's thread, ADR 0071).
  if (conversation) await core.db.prepare("UPDATE messages SET conversation = ? WHERE id = ? AND conversation IS NULL").bind(conversation, id).run();
  try {
    const r = await provider.send({
      channel: handle.channel,
      to: handle.address!,
      text: m.text ?? "",
      key: m.id,
      ...(conversation ? { conversation } : {}),
      ...(handle.line ? { line: handle.line } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(speaker ? { speaker } : {}),
    });
    const said = r.conversation ?? conversation ?? null;
    await core.db.batch([
      core.db
        .prepare("UPDATE messages SET status = 'sent', reason = NULL, text = NULL, handle_id = ?, channel = ?, provider = ?, provider_message_id = ?, conversation = COALESCE(conversation, ?) WHERE id = ?")
        .bind(handle.id, handle.channel, provider.name, r.providerMessageId, said, id),
      ...(!provider.isThread && r.conversation && r.conversation !== handle.conversation ? [core.db.prepare("UPDATE handles SET conversation = ?, updated_at = ? WHERE id = ?").bind(r.conversation, now, handle.id)] : []),
      sentEvent(core, { id, orgId: m.org_id, personId: m.person_id, party: m.party, status: "sent", reason: null, channel: handle.channel }, now),
    ]);
    // Where it was asked, one line that says where the answer went, and nothing of the answer; only for a turn
    // that read nothing untrusted.
    if (moved && m.home === "clean") {
      await provider
        .send({ channel: handle.channel, to: handle.address!, text: COPY.homeMoved, key: `${m.id}:moved`, conversation: moved, ...(handle.line ? { line: handle.line } : {}), ...(speaker ? { speaker } : {}) })
        .catch((err: unknown) => log.warn("a home reply's pointer failed", { message: id, channel: handle.channel, ...errorFields(err) }));
    }
    return { id: id as SendResult["id"], status: "sent" };
  } catch (err) {
    log.warn("the provider refused a send", { message: id, channel: handle.channel, ...errorFields(err) });
    return fail("failed", "provider_unavailable");
  }
}

/**
 * Where a message goes. Without threads, the handle's conversation, as ever.
 * With threads (Slack, ADR 0066): the thread of the message it answers; else
 * where this sender last spoke with the person; else the handle's own
 * conversation when that is not a thread; else a new one (the direct
 * message). A sender never writes into a thread someone else started.
 */
async function conversationFor(
  core: Core,
  provider: MessagingProvider,
  handle: HandleRow,
  m: MessageRow,
  answered: { conversation: string | null; handle_id: string | null } | null,
): Promise<string | undefined> {
  if (!provider.isThread) return handle.conversation ?? undefined;
  if (answered?.conversation && answered.handle_id === handle.id) return answered.conversation;
  const last = await core.db
    .prepare("SELECT conversation FROM messages WHERE handle_id = ? AND org_id = ? AND party = ? AND conversation IS NOT NULL AND id != ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind(handle.id, m.org_id, m.party, m.id)
    .first<{ conversation: string }>();
  if (last) return last.conversation;
  if (handle.conversation && !provider.isThread(handle.conversation)) return handle.conversation;
  return undefined;
}

/** Whether only the person and the line are in a conversation. A provider that cannot say takes only direct ones. */
function isDirect(provider: MessagingProvider, conversation: string): boolean {
  return provider.isDirect ? provider.isDirect(conversation) : true;
}

/**
 * The person's direct conversation with the line, for a home reply asked in a
 * shared one: the last direct conversation this handle had that is not a
 * thread someone started, else a new one (the provider opens a direct message).
 */
async function directConversation(core: Core, provider: MessagingProvider, handle: HandleRow): Promise<string | undefined> {
  const { results } = await core.db
    .prepare("SELECT conversation FROM messages WHERE handle_id = ? AND conversation IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 50")
    .bind(handle.id)
    .all<{ conversation: string }>();
  const candidates = [...results.map((r) => r.conversation), ...(handle.conversation ? [handle.conversation] : [])];
  return candidates.find((c) => c && isDirect(provider, c) && !provider.isThread?.(c));
}

/** An agent is shown with its name and face where the channel can; the service and products speak as the app. */
async function speakerFor(core: Core, orgId: string, party: string): Promise<{ name: string; iconUrl?: string } | undefined> {
  if (!party.startsWith("agent:")) return undefined;
  const agentId = party.slice("agent:".length);
  const a = await core.db
    .prepare("SELECT a.name, c.color FROM agents a LEFT JOIN agent_colors c ON c.org_id = a.org_id AND c.agent_id = a.agent_id WHERE a.org_id = ? AND a.agent_id = ?")
    .bind(orgId, agentId)
    .first<{ name: string; color: string | null }>();
  if (!a) return undefined;
  return { name: a.name, ...(core.publicUrl ? { iconUrl: faceUrl(core.publicUrl, agentId, a.color) } : {}) };
}

/** Remember what an agent is called, from its own token. Written only when it changed. */
export async function noteAgent(core: Core, orgId: string, agent: { id: string; name: string }): Promise<void> {
  const name = agent.name.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return;
  await core.db
    .prepare("INSERT INTO agents (org_id, agent_id, name, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (org_id, agent_id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at WHERE agents.name != excluded.name")
    .bind(orgId, agent.id, name, core.now())
    .run();
}

/**
 * The colour Accounts holds for an agent (`agent.updated`), kept only when its
 * version is newer than the one held: a repeat or a late delivery changes
 * nothing. A name outside the palette is kept as null, the colour its id gives.
 */
async function applyAgentColor(core: Core, orgId: string, agentId: string, color: string | null, version: number): Promise<void> {
  await core.db
    .prepare(
      "INSERT INTO agent_colors (org_id, agent_id, color, version, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (org_id, agent_id) DO UPDATE SET color = excluded.color, version = excluded.version, updated_at = excluded.updated_at WHERE agent_colors.version < excluded.version",
    )
    .bind(orgId, agentId, isFaceColor(color) ? color : null, version, core.now())
    .run();
}

/** Send what quiet hours held, now that they ended. */
export async function deliverDeferred(core: Core, limit = 100): Promise<number> {
  const { results } = await core.db.prepare("SELECT id FROM messages WHERE status = 'deferred' AND send_after <= ? ORDER BY send_after LIMIT ?").bind(core.now(), limit).all<{ id: string }>();
  let n = 0;
  for (const r of results) {
    const claimed = await core.db.prepare("UPDATE messages SET status = 'queued' WHERE id = ? AND status = 'deferred'").bind(r.id).run();
    if (!claimed.meta.changes) continue;
    if ((await deliver(core, r.id)).status === "sent") n++;
  }
  return n;
}

// ---- delivery receipts --------------------------------------------------------------

const RECEIPT_RANK: Record<string, number> = { failed: 1, delivered: 2, read: 3 };

/**
 * What a provider reported about messages that went out. Each receipt once; a
 * receipt never moves a message backwards (read, then a late delivered, stays
 * read), and a failure after delivery is not a failure.
 */
export async function applyReceipts(core: Core, via: string, receipts: readonly DeliveryReceipt[]): Promise<number> {
  let applied = 0;
  for (const r of receipts) {
    const now = core.now();
    const fresh = await core.db.prepare("INSERT OR IGNORE INTO deliveries (id, at) VALUES (?, ?)").bind(`${via}:${r.deliveryId}`, now).run();
    if (!fresh.meta.changes) continue;
    const m = await core.db
      .prepare("SELECT * FROM messages WHERE provider = ? AND provider_message_id = ? AND direction = 'out'")
      .bind(via, r.providerMessageId)
      .first<MessageRow & { delivery: string | null }>();
    if (!m || (RECEIPT_RANK[m.delivery ?? ""] ?? 0) >= RECEIPT_RANK[r.status]!) continue;
    if (r.status === "failed" && m.delivery) continue;
    // A question whose message the provider reports it could not deliver is settled as unsent in the same batch
    // (ADR 0071). A later "delivered" never reopens it: the settlement only moves an open question.
    const q = messageUndelivered({ ...m, delivery: r.status }) ? await core.db.prepare("SELECT * FROM questions WHERE message_id = ? AND status = 'open'").bind(m.id).first<QuestionRow>() : null;
    await core.db.batch([
      core.db.prepare("UPDATE messages SET delivery = ?, delivery_at = ? WHERE id = ?").bind(r.status, r.at, m.id),
      ...(q ? unsent(core, q, m.id, "undelivered", now) : []),
      eventStatement(
        core.db,
        { orgId: m.org_id, type: MESSAGING_EVENT_TYPES.delivered, subject: messagingUrn("message", m.id), data: { person: m.person_id, message: m.id, sender: m.party, ...(m.channel ? { channel: m.channel } : {}), status: r.status } },
        now,
      ),
    ]);
    applied++;
  }
  return applied;
}

// ---- reading -----------------------------------------------------------------------

/** Unread messages to a destination in a workspace, oldest first. With `markRead`, reading them is acknowledging them. */
export async function inbox(core: Core, orgId: string, party: Sender, opts: { limit?: number; markRead?: boolean } = {}): Promise<InboxMessage[]> {
  const { results } = await core.db
    .prepare("SELECT * FROM messages WHERE org_id = ? AND party = ? AND direction = 'in' AND read_at IS NULL AND text IS NOT NULL ORDER BY created_at LIMIT ?")
    .bind(orgId, senderKey(party), Math.min(Math.max(opts.limit ?? 20, 1), 100))
    .all<MessageRow>();
  if (opts.markRead && results.length) await acknowledge(core, orgId, party, results.map((r) => r.id));
  return results.map((r) => ({
    id: r.id as InboxMessage["id"],
    person: r.person_id,
    channel: r.channel!,
    senderProof: CHANNEL_SENDER_PROOF[r.channel!] === "platform" ? "platform" : "carrier",
    text: r.text ?? "",
    receivedAt: r.created_at,
  }));
}

export async function acknowledge(core: Core, orgId: string, party: Sender, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const marks = ids.map(() => "?").join(",");
  const r = await core.db
    .prepare(`UPDATE messages SET read_at = ? WHERE org_id = ? AND party = ? AND direction = 'in' AND read_at IS NULL AND id IN (${marks})`)
    .bind(core.now(), orgId, senderKey(party), ...ids)
    .run();
  return r.meta.changes;
}

// ---- a resident's home conversation (ADR 0076) --------------------------------------

/**
 * Only an agent the agent layer hosts: the routes below act for the agent
 * itself, so a machine token that could name any agent in the workspace could
 * read, clear or rename anyone's inbox. Unknown agents are not found.
 */
export async function requireHosted(core: Core, orgId: string, agentId: string): Promise<void> {
  if (!core.hosted) throw new Refused(503, "unavailable", "the agent registry cannot be read");
  let hosted: boolean;
  try {
    hosted = await core.hosted(orgId, agentId);
  } catch (err) {
    log.warn("the agent registry could not be read", { orgId, ...errorFields(err) });
    throw new Refused(503, "unavailable", "the agent registry cannot be read");
  }
  if (!hosted) throw new Refused(404, "not_found", "no such agent here");
}

/**
 * Name an agent in a workspace for `@Name`, deterministically: a name another
 * agent there already holds (in any case) is refused, so a message naming it
 * always reaches the agent that held it first. `rename` false only fills in a
 * name the agent does not have yet.
 */
async function nameHomeAgent(core: Core, orgId: string, agent: { id: string; name: string }, rename: boolean): Promise<"named" | "taken" | "kept"> {
  const name = agent.name.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return "kept";
  const other = await core.db
    .prepare("SELECT agent_id FROM agents WHERE org_id = ? AND agent_id != ? AND lower(name) = lower(?) LIMIT 1")
    .bind(orgId, agent.id, name)
    .first<{ agent_id: string }>();
  if (other) return "taken";
  if (!rename) {
    await core.db.prepare("INSERT OR IGNORE INTO agents (org_id, agent_id, name, updated_at) VALUES (?, ?, ?, ?)").bind(orgId, agent.id, name, core.now()).run();
    return "kept";
  }
  await noteAgent(core, orgId, { id: agent.id, name });
  return "named";
}

/** The agent layer reads the unread messages people sent to one of its residents: the same inbox an agent reads through the gateway. */
export async function homeInbox(core: Core, orgId: string, agent: { id: string; name?: string | undefined }, limit: number): Promise<InboxMessage[]> {
  await requireHosted(core, orgId, agent.id);
  if (agent.name) await nameHomeAgent(core, orgId, { id: agent.id, name: agent.name }, false);
  return inbox(core, orgId, { kind: "agent", id: agent.id }, { limit });
}

/** The resident answered (or will not answer) these messages: they leave its inbox. */
export async function homeAcknowledge(core: Core, orgId: string, agent: string, ids: string[]): Promise<number> {
  await requireHosted(core, orgId, agent);
  return acknowledge(core, orgId, { kind: "agent", id: agent }, ids);
}

/** Remember what a resident is called, so a person can write `@Name` to it before it ever wrote to them. */
export async function homeIntroduce(core: Core, orgId: string, agent: { id: string; name: string }): Promise<void> {
  await requireHosted(core, orgId, agent.id);
  if ((await nameHomeAgent(core, orgId, agent, true)) === "taken") throw new Refused(409, "name_taken", "another agent here goes by that name");
}

/**
 * A resident's reply, sent for its principal by the agent layer. One send API:
 * the person's consent (they chose it, or wrote to it within the window),
 * STOP, limits, quiet hours (an answer within the window goes at once), the
 * scrubber and the provider, as for an agent's `messaging_send`; and only into
 * a direct conversation (`deliver`).
 */
export async function homeReply(core: Core, orgId: string, req: HomeReplyRequest): Promise<SendResult> {
  await requireHosted(core, orgId, req.agent);
  await nameHomeAgent(core, orgId, { id: req.agent, name: req.name }, false);
  return send(core, orgId, { kind: "agent", id: req.agent }, { person: req.person, text: req.text, idempotencyKey: req.idempotencyKey, ...(req.replyTo ? { replyTo: req.replyTo } : {}) }, { home: req.untrusted ? "untrusted" : "clean" });
}

// ---- approvals ----------------------------------------------------------------------

/** Govern asked for approval of a held call: prompt each person in the workspace who chose prompts there, on one verified handle. */
export async function promptForApproval(core: Core, orgId: string, event: { subject?: string | undefined; data?: unknown }): Promise<number> {
  const approvalId = /^urn:admetos:govern:call_approval:(apr_[0-9a-z]{26})$/.exec(event.subject ?? "")?.[1];
  const parsed = CallApprovalRequested.safeParse(event.data);
  if (!approvalId || !parsed.success) return 0;
  const approval = parsed.data;
  const now = core.now();
  const due = approval.object.due ? Date.parse(approval.object.due) : Infinity;
  if (due <= now) return 0;
  const routes = (await core.db.prepare("SELECT * FROM routes WHERE org_id = ? AND approvals = 1").bind(orgId).all<RouteRow>()).results;
  const link = `${core.accountsUrl}/l/${encodeURIComponent(callApprovalUrn(approvalId))}`;
  let sent = 0;
  for (const r of routes) {
    // Whoever asked never approves their own call.
    if (approval.requester?.id === r.person_id) continue;
    const h = (await handlesOf(core.db, r.person_id)).find((x) => x.status === "verified" && x.is_primary === 1 && x.approvals === 1 && x.stopped_at === null && x.address);
    if (!h || !providerFor(core, h.channel, h.provider)) continue;
    const s = await settingsOf(core.db, r.person_id);
    // During quiet hours the prompt is not sent: the request still waits in Operate.
    if (s?.quiet_start && s.quiet_end && s.time_zone && inQuietHours({ start: s.quiet_start, end: s.quiet_end, timeZone: s.time_zone }, now)) continue;
    const nonce = newCode(APPROVAL_NONCE_LENGTH);
    const may = mayApproveByReply({ channel: h.channel, verifiedAt: h.verified_at }, approval, now);
    const id = newId("ask");
    const inserted = await core.db
      .prepare("INSERT OR IGNORE INTO prompts (id, person_id, org_id, handle_id, approval, nonce_hash, may_approve, expires_at, created_at, title, sensitive) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, r.person_id, orgId, h.id, approvalId, await sha256(nonce), may ? 1 : 0, Math.min(due, now + APPROVAL_NONCE_TTL_SECONDS * 1000), now, approval.object.title, approval.sensitive === false ? 0 : 1)
      .run();
    if (!inserted.meta.changes) continue;
    const { text, actions } = promptLines(approval.object.title, link, nonce, may);
    await reply(core, h, text, `prompt:${id}`, { actions, private: true });
    sent++;
  }
  return sent;
}

/** What a prompt says, and its buttons: where the channel draws them, each one is the same reply typed out. */
function promptLines(title: string, link: string, nonce: string, may: boolean): { text: string; actions: ReplyAction[] } {
  return {
    text: may ? COPY.promptApprove(title, nonce) : COPY.promptLink(title, link, nonce),
    actions: [...(may ? [{ label: "Approve", reply: `YES ${nonce}`, style: "primary" as const }] : []), { label: "Refuse", reply: `NO ${nonce}`, style: "danger" as const }],
  };
}

/** Most requests one list draws, and most live keys one handle holds for one prompt. */
export const HELD_LIST_MAX = 10;
const KEYS_PER_PROMPT = 10;

export interface HeldApproval {
  approval: string;
  title: string;
  text: string;
  actions: ReplyAction[];
}

/**
 * The requests that still wait on a person in a workspace (ADR 0070): every
 * prompt the service sent them there that is open, unanswered and not past
 * its time, newest first. Each comes with a fresh nonce bound to the handle
 * that asked, so its buttons are that handle's replies and nobody else's. A
 * request may be approved from it only as the prompt itself allows it: Govern
 * marked it not sensitive and the handle may approve by reply.
 */
export async function heldApprovals(core: Core, personId: string, orgId: string, h: HandleRow): Promise<HeldApproval[]> {
  const now = core.now();
  const { results } = await core.db
    .prepare("SELECT * FROM prompts WHERE person_id = ? AND org_id = ? AND answered_at IS NULL AND closed_at IS NULL AND expires_at > ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .bind(personId, orgId, now, HELD_LIST_MAX)
    .all<PromptRow>();
  const out: HeldApproval[] = [];
  for (const p of results) {
    const nonce = newCode(APPROVAL_NONCE_LENGTH);
    const may = mayApproveByReply({ channel: h.channel, verifiedAt: h.verified_at }, p.sensitive === 0 ? { sensitive: false } : {}, now);
    await core.db.batch([
      core.db
        .prepare("INSERT INTO prompt_keys (prompt_id, person_id, org_id, handle_id, nonce_hash, may_approve, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(p.id, personId, orgId, h.id, await sha256(nonce), may ? 1 : 0, p.expires_at, now),
      // A handle that keeps asking keeps only its newest few keys for a prompt.
      core.db
        .prepare("DELETE FROM prompt_keys WHERE prompt_id = ? AND handle_id = ? AND rowid NOT IN (SELECT rowid FROM prompt_keys WHERE prompt_id = ? AND handle_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)")
        .bind(p.id, h.id, p.id, h.id, KEYS_PER_PROMPT),
    ]);
    const title = p.title ?? "A request";
    const link = `${core.accountsUrl}/l/${encodeURIComponent(callApprovalUrn(p.approval))}`;
    out.push({ approval: p.approval, title, ...promptLines(title, link, nonce, may) });
  }
  return out;
}

/** Govern decided, or the call ran: prompts for it stop taking answers. */
export async function closePrompts(core: Core, orgId: string, subject: string | undefined): Promise<void> {
  const approvalId = /^urn:admetos:govern:call_approval:(apr_[0-9a-z]{26})$/.exec(subject ?? "")?.[1];
  if (!approvalId) return;
  await core.db.prepare("UPDATE prompts SET closed_at = ? WHERE org_id = ? AND approval = ? AND closed_at IS NULL").bind(core.now(), orgId, approvalId).run();
}

/** One Govern event from the workspace's pull consumer. */
export async function onGovernEvent(core: Core, orgId: string, e: { type: string; subject?: string | undefined; data?: unknown }): Promise<void> {
  if (e.type === CALL_APPROVAL_EVENT_TYPES.requested) await promptForApproval(core, orgId, e);
  else if (e.type === CALL_APPROVAL_EVENT_TYPES.decided || e.type === CALL_APPROVAL_EVENT_TYPES.executed) await closePrompts(core, orgId, e.subject);
}

// ---- questions (ADR 0071) -------------------------------------------------------------

async function questionRow(core: Core, id: string): Promise<QuestionRow | null> {
  return core.db.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first<QuestionRow>();
}

/**
 * A question whose message never reached the person is settled as refused (never sent), and its asker is told once
 * with `outcome: "unsent"` (ADR 0071). The update moves it only from open, only while its message is this one and
 * before its expiry; the event goes only with that move, keyed by a token the update wrote, so two settlements racing
 * publish one event. Returned as statements, to go in the batch that records the refusal.
 */
function unsent(core: Core, q: Pick<QuestionRow, "id" | "org_id" | "person_id" | "party">, messageId: string, reason: string, now: number): D1PreparedStatement[] {
  const token = crypto.randomUUID();
  return [
    core.db
      .prepare("UPDATE questions SET status = 'refused', reason = ?, settled_at = ?, settled_by = ? WHERE id = ? AND status = 'open' AND message_id = ? AND expires_at > ?")
      .bind(reason, now, token, q.id, messageId, now),
    eventStatement(
      core.db,
      { orgId: q.org_id, type: MESSAGING_EVENT_TYPES.questionAnswered, subject: messagingUrn("question", q.id), data: { person: q.person_id, question: q.id, agent: q.party.slice("agent:".length), message: messageId, outcome: "unsent" } },
      now,
      { sql: "EXISTS (SELECT 1 FROM questions WHERE id = ? AND settled_by = ?)", binds: [q.id, token] },
    ),
  ];
}

/**
 * A message that never reached the person: refused or failed before it went, or reported by the provider as not
 * delivered (providers report every terminal non-delivery, bounced and undelivered included, as `failed`).
 */
export function messageUndelivered(m: { status: string; delivery?: string | null }): boolean {
  return m.status === "refused" || m.status === "failed" || m.delivery === "failed";
}

/**
 * A question and its message never disagree: an open question whose message ended without going (refused, failed)
 * is settled as unsent before anyone reads it, whichever path recorded the message's end (ADR 0071).
 */
async function reconciled(core: Core, q: QuestionRow): Promise<QuestionRow> {
  if (q.status !== "open" || !q.message_id) return q;
  const m = await core.db.prepare("SELECT status, reason, delivery FROM messages WHERE id = ?").bind(q.message_id).first<{ status: string; reason: string | null; delivery: string | null }>();
  if (!m || !messageUndelivered(m)) return q;
  await core.db.batch(unsent(core, q, q.message_id, m.status === "sent" ? "undelivered" : (m.reason ?? m.status), core.now()));
  return (await questionRow(core, q.id)) ?? q;
}

/** What the asker reads. A question past its expiry reads as closed, whether or not anything closed it yet. */
async function questionView(core: Core, row: QuestionRow): Promise<QuestionView> {
  const q = await reconciled(core, row);
  const expired = q.status === "open" && core.now() >= q.expires_at;
  const view: QuestionView = { id: q.id as QuestionView["id"], status: expired ? "closed" : q.status, expiresAt: q.expires_at, ...(expired ? { reason: "expired" } : q.reason ? { reason: q.reason } : {}) };
  if (q.status === "answered" && q.answer_message_id) {
    const m = await core.db.prepare("SELECT * FROM messages WHERE id = ?").bind(q.answer_message_id).first<MessageRow>();
    if (m?.channel) view.answer = { message: m.id as MessageId, text: m.text, at: m.created_at, channel: m.channel, senderProof: CHANNEL_SENDER_PROOF[m.channel] === "platform" ? "platform" : "carrier" };
  }
  return view;
}

async function ownQuestion(core: Core, orgId: string, agent: string, id: string): Promise<QuestionRow> {
  const q = await questionRow(core, id);
  // Another workspace's or another agent's question is not there.
  if (!q || q.org_id !== orgId || q.party !== `agent:${agent}`) throw new Refused(404, "not_found", "no such question");
  return q;
}

/**
 * An agent asks a person one question (ADR 0071). It goes as one send, so
 * consent, opt-out, limits and quiet hours apply exactly as to any message;
 * the same id is the same question, whatever the asker retries.
 */
export async function askQuestion(core: Core, orgId: string, req: QuestionRequest): Promise<QuestionView> {
  const now = core.now();
  const party = `agent:${req.agent}`;
  let q = await questionRow(core, req.id);
  if (q && (q.org_id !== orgId || q.party !== party)) throw new Refused(409, "conflict", "that question id is taken");
  // Withdrawn before it was asked (the asker closed this id first): it stays closed, and nothing is sent.
  if (q && q.person_id === null) return questionView(core, q);
  if (q && q.person_id !== req.person) throw new Refused(409, "conflict", "that question id is taken");
  if (q && (q.status !== "open" || q.message_id)) return questionView(core, q);
  if (!q && (req.expiresAt <= now || req.expiresAt > now + QUESTION_TTL_MS + MINUTE)) throw new Refused(400, "invalid_request", "a question expires within a day");
  // The code only tells two open questions apart; the handle the answer comes from is what binds it. It is made
  // once, with the row, and kept until the message is recorded, so a retry after a partial send (the message went,
  // the row did not learn of it) resends the same code that the idempotent send already used.
  if (!q) {
    const fresh = newCode(QUESTION_NONCE_LENGTH);
    await core.db
      .prepare("INSERT OR IGNORE INTO questions (id, org_id, party, person_id, nonce_hash, nonce, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)")
      .bind(req.id, orgId, party, req.person, await sha256(fresh), fresh, req.expiresAt, now)
      .run();
    q = (await questionRow(core, req.id))!;
    if (q.org_id !== orgId || q.party !== party) throw new Refused(409, "conflict", "that question id is taken");
    if (q.person_id === null) return questionView(core, q);
    if (q.person_id !== req.person) throw new Refused(409, "conflict", "that question id is taken");
    if (q.status !== "open" || q.message_id) return questionView(core, q);
  }
  if (!q.nonce) throw new Refused(409, "conflict", "that question is being sent");
  // The question learns its message in the batch that records it, before the provider is called: a reply that comes
  // back while the send is still in flight (or after it failed) can claim the question.
  // A send refused on the spot settles the question in that same batch, so no stop between the two can leave an open
  // question on a message that never went.
  const asked = q;
  const linkTo = (messageId: string) => core.db.prepare("UPDATE questions SET message_id = ?, nonce = NULL WHERE id = ? AND message_id IS NULL").bind(messageId, req.id);
  const sent = await send(core, orgId, { kind: "agent", id: req.agent }, { person: req.person, text: COPY.question(req.name, req.text, q.nonce), idempotencyKey: `question:${req.id}` }, {
    link: (messageId, refused) => [linkTo(messageId), ...(refused ? unsent(core, asked, messageId, refused, now) : [])],
  });
  // A retry whose message was recorded earlier (the idempotent send answered it) links it here; reading the question
  // then settles it if that message never went.
  await linkTo(sent.id).run();
  return questionView(core, (await questionRow(core, req.id))!);
}

export async function readQuestion(core: Core, orgId: string, agent: string, id: string): Promise<QuestionView> {
  return questionView(core, await ownQuestion(core, orgId, agent, id));
}

/** The asker gives up on a question (it expired, or the agent was paused). An answer that won first stays the answer. */
export async function closeQuestion(core: Core, orgId: string, agent: string, id: string): Promise<QuestionView> {
  const now = core.now();
  // A close for an id not asked yet is a withdrawal that overtook its create (the asker was paused while the ask was
  // on its way): it leaves a closed row for this workspace and agent, naming nobody, so the create finds it closed
  // and sends nothing. Ids are the asker's own, and another agent's or workspace's id is never taken over.
  if (!(await questionRow(core, id))) {
    await core.db
      .prepare("INSERT OR IGNORE INTO questions (id, org_id, party, person_id, nonce_hash, nonce, status, reason, expires_at, created_at, settled_at) VALUES (?, ?, ?, NULL, NULL, NULL, 'closed', 'withdrawn', ?, ?, ?)")
      .bind(id, orgId, `agent:${agent}`, now + QUESTION_TTL_MS, now, now)
      .run();
  }
  // A question whose message never went is unsent, not closed: settle that first, so it is said once and truly.
  const q = await reconciled(core, await ownQuestion(core, orgId, agent, id));
  // Closing withdraws the question's message if it has not gone yet (quiet hours held it), in the same batch: a
  // question nobody may answer any more is never sent.
  const [, withdrawn] = await core.db.batch([
    core.db.prepare("UPDATE questions SET status = 'closed', reason = ?, settled_at = ? WHERE id = ? AND status = 'open'").bind(now >= q.expires_at ? "expired" : "closed", now, id),
    core.db
      .prepare("UPDATE messages SET status = 'refused', reason = 'withdrawn', text = NULL WHERE id = ? AND status = 'deferred' AND EXISTS (SELECT 1 FROM questions WHERE id = ? AND status <> 'open')")
      .bind(q.message_id, id),
  ]);
  if (withdrawn!.meta.changes && q.message_id && q.person_id) await sentEvent(core, { id: q.message_id, orgId: q.org_id, personId: q.person_id, party: q.party, status: "refused", reason: "withdrawn", channel: null }, now).run();
  return questionView(core, (await questionRow(core, id))!);
}

/**
 * A person's message on the handle a question went to. A leading code names
 * the question; without one, the only question open in this conversation is
 * the one answered. The first answer claims it (compare-and-set, with the
 * answer and its event in the same batch); anything after is an ordinary
 * message, or, if it named a closed question by its code, told so.
 */
async function answerQuestion(core: Core, h: HandleRow, m: InboundMessage, now: number, only?: { thread: string }): Promise<boolean> {
  // `only.thread`: a reply heard in a shared channel counts only in the thread the question was asked in. A question
  // sent at the top of a conversation is answered in it, or in the thread started on the question itself (Slack's
  // "Reply in thread" names that thread by the question's own message, `channel:ts`).
  const inThread = only ? " AND (o.conversation = ? OR o.provider_message_id = ?)" : "";
  const threadBinds = only ? [only.thread, only.thread] : [];
  const open = (
    await core.db
      .prepare(
        `SELECT q.*, o.conversation AS conversation, o.provider_message_id AS sent_as FROM questions q JOIN messages o ON o.id = q.message_id WHERE q.person_id = ? AND q.status = 'open' AND q.expires_at > ? AND o.handle_id = ? AND o.status IN ('sent', 'queued')${inThread} ORDER BY q.created_at`,
      )
      .bind(h.person_id, now, h.id, ...threadBinds)
      .all<QuestionRow & { conversation: string | null; sent_as: string | null }>()
  ).results;
  let text = m.text.trim();
  let q: (typeof open)[number] | undefined;
  const lead = new RegExp(`^([A-Za-z0-9]{${QUESTION_NONCE_LENGTH}})(?:[\\s:,.]+|$)`).exec(text);
  if (lead) {
    const hash = await sha256(lead[1]!.toUpperCase());
    q = open.find((x) => x.nonce_hash === hash);
    if (q) text = text.slice(lead[0].length).trim() || text;
    else {
      // A code of a question on this handle that is no longer open (answered, closed, expired): the reply was meant
      // for that one. It is told so and never falls through to another question.
      const settled = await core.db
        .prepare(`SELECT 1 AS n FROM questions q JOIN messages o ON o.id = q.message_id WHERE q.person_id = ? AND q.nonce_hash = ? AND o.handle_id = ?${inThread} LIMIT 1`)
        .bind(h.person_id, hash, h.id, ...threadBinds)
        .first<{ n: number }>();
      if (settled) {
        await reply(core, h, COPY.questionClosed, `question:${m.deliveryId}`);
        return true;
      }
    }
  }
  if (!open.length) return false;
  if (!q) {
    const here = open.filter((x) => x.conversation === null || x.conversation === m.conversation || (x.sent_as !== null && x.sent_as === m.conversation));
    if (here.length > 1) {
      await reply(core, h, COPY.questionWhich, `question:${m.deliveryId}`);
      return true;
    }
    q = here[0];
  }
  if (!q) return false;
  const id = newId("msg");
  const won = { sql: "EXISTS (SELECT 1 FROM questions WHERE id = ? AND answer_message_id = ?)", binds: [q.id, id] };
  const [claimed] = await core.db.batch([
    core.db.prepare("UPDATE questions SET status = 'answered', answer_message_id = ?, settled_at = ? WHERE id = ? AND status = 'open' AND expires_at > ?").bind(id, now, q.id, now),
    // The answer is a message to the agent that asked, read through the question rather than the inbox.
    core.db
      .prepare(
        `INSERT INTO messages (id, direction, person_id, org_id, handle_id, channel, party, text, status, provider_message_id, conversation, read_at, created_at) SELECT ?, 'in', ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?, ? WHERE ${won.sql}`,
      )
      .bind(id, h.person_id, q.org_id, h.id, m.channel, q.party, text, m.providerMessageId, m.conversation, now, now, ...won.binds),
    eventStatement(
      core.db,
      { orgId: q.org_id, type: MESSAGING_EVENT_TYPES.questionAnswered, subject: messagingUrn("question", q.id), data: { person: h.person_id, question: q.id, agent: q.party.slice("agent:".length), message: id } },
      now,
      won,
    ),
  ]);
  if (!claimed!.meta.changes) {
    // Someone else's answer won the race. Named by its code, it is told; otherwise it is an ordinary message.
    if (!lead || text === m.text.trim()) return false;
    await reply(core, h, COPY.questionClosed, `question:${m.deliveryId}`);
    return true;
  }
  await reply(core, h, COPY.questionAnswered, `question:${m.deliveryId}`);
  return true;
}

// ---- lifecycle ----------------------------------------------------------------------

/** Accounts' lifecycle events (ADR 0020), each once. Only events about the token's own workspace apply. */
export async function applyLifecycle(core: Core, tokenOrg: string, delivery: MessagingLifecycleDelivery): Promise<number> {
  let applied = 0;
  for (const e of delivery.events) {
    if (e.orgid !== tokenOrg) continue;
    const effect = messagingLifecycleEffect(e.type, e.data ?? {});
    if (!effect || ("org" in effect && effect.org !== tokenOrg)) continue;
    const fresh = await core.db.prepare("INSERT OR IGNORE INTO lifecycle_events (id, at) VALUES (?, ?)").bind(e.id, core.now()).run();
    if (!fresh.meta.changes) continue;
    try {
      await applyEffect(core, effect);
    } catch (err) {
      await core.db.prepare("DELETE FROM lifecycle_events WHERE id = ?").bind(e.id).run();
      throw err;
    }
    applied++;
  }
  return applied;
}

async function applyEffect(core: Core, effect: NonNullable<ReturnType<typeof messagingLifecycleEffect>>): Promise<void> {
  const db = core.db;
  switch (effect.kind) {
    case "color":
      await applyAgentColor(core, effect.org, effect.agentId, effect.color, effect.version);
      return;
    case "erase": {
      // The account is gone: every handle, consent record and message of the person, in every workspace.
      await dropHandles(core, await handlesOf(db, effect.userId));
      await db.batch([
        db.prepare("DELETE FROM routes WHERE person_id = ?").bind(effect.userId),
        db.prepare("DELETE FROM grants WHERE person_id = ?").bind(effect.userId),
        db.prepare("DELETE FROM settings WHERE person_id = ?").bind(effect.userId),
        db.prepare("DELETE FROM consents WHERE person_id = ?").bind(effect.userId),
        db.prepare("DELETE FROM prompts WHERE person_id = ?").bind(effect.userId),
        db.prepare("DELETE FROM questions WHERE person_id = ?").bind(effect.userId),
        db.prepare("DELETE FROM prompt_keys WHERE person_id = ?").bind(effect.userId),
        db.prepare("DELETE FROM messages WHERE person_id = ?").bind(effect.userId),
        db.prepare("DELETE FROM install_states WHERE person_id = ?").bind(effect.userId),
        // An install outlives the person who made it; their id does not.
        db.prepare("UPDATE installs SET installed_by = 'erased' WHERE installed_by = ?").bind(effect.userId),
      ]);
      return;
    }
    case "member":
      await db.batch([
        db.prepare("DELETE FROM routes WHERE person_id = ? AND org_id = ?").bind(effect.userId, effect.org),
        db.prepare("DELETE FROM grants WHERE person_id = ? AND org_id = ?").bind(effect.userId, effect.org),
        db.prepare("UPDATE prompts SET closed_at = ? WHERE person_id = ? AND org_id = ? AND closed_at IS NULL").bind(core.now(), effect.userId, effect.org),
        db.prepare("UPDATE questions SET status = 'closed', reason = 'member_removed', settled_at = ? WHERE person_id = ? AND org_id = ? AND status = 'open'").bind(core.now(), effect.userId, effect.org),
        db.prepare("DELETE FROM prompt_keys WHERE person_id = ? AND org_id = ?").bind(effect.userId, effect.org),
        db.prepare("DELETE FROM messages WHERE person_id = ? AND org_id = ?").bind(effect.userId, effect.org),
        db.prepare("UPDATE settings SET default_org = NULL WHERE person_id = ? AND default_org = ?").bind(effect.userId, effect.org),
      ]);
      return;
    case "org":
      await db.batch([
        db.prepare("DELETE FROM routes WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM grants WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM prompts WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM questions WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM prompt_keys WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM messages WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM consumers WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM agents WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM agent_colors WHERE org_id = ?").bind(effect.org),
        // Lines installed for the workspace stop routing; their credentials go with them.
        db.prepare("DELETE FROM installs WHERE org_id = ?").bind(effect.org),
        db.prepare("DELETE FROM install_states WHERE org_id = ?").bind(effect.org),
        db.prepare("UPDATE settings SET default_org = NULL WHERE default_org = ?").bind(effect.org),
      ]);
      return;
    case "agent":
    case "app": {
      const key = effect.kind === "agent" ? `agent:${effect.agentId}` : `app:${effect.appId}`;
      await db.batch([
        db.prepare("DELETE FROM routes WHERE org_id = ? AND destination = ?").bind(effect.org, key),
        db.prepare("DELETE FROM grants WHERE org_id = ? AND sender = ?").bind(effect.org, key),
        db.prepare("UPDATE messages SET text = NULL, read_at = COALESCE(read_at, ?) WHERE org_id = ? AND party = ? AND direction = 'in'").bind(core.now(), effect.org, key),
        db.prepare("UPDATE messages SET status = 'refused', reason = 'not_permitted', text = NULL WHERE org_id = ? AND party = ? AND status = 'deferred'").bind(effect.org, key),
        db.prepare("UPDATE questions SET status = 'closed', reason = 'revoked', settled_at = ? WHERE org_id = ? AND party = ? AND status = 'open'").bind(core.now(), effect.org, key),
        ...(effect.kind === "agent"
          ? [db.prepare("DELETE FROM agents WHERE org_id = ? AND agent_id = ?").bind(effect.org, effect.agentId), db.prepare("DELETE FROM agent_colors WHERE org_id = ? AND agent_id = ?").bind(effect.org, effect.agentId)]
          : []),
      ]);
      return;
    }
  }
}

// ---- upkeep -------------------------------------------------------------------------

/** Expire unfinished proofs, drop text past its retention, and forget old deliveries. */
export async function upkeep(core: Core): Promise<{ expired: number }> {
  const now = core.now();
  const stale = (
    await core.db
      .prepare("SELECT h.* FROM handles h LEFT JOIN verifications v ON v.handle_id = h.id WHERE h.status = 'pending' AND (v.handle_id IS NULL OR v.expires_at < ?)")
      .bind(now - DAY)
      .all<HandleRow>()
  ).results;
  await dropHandles(core, stale);
  await core.db.batch([
    core.db.prepare("UPDATE messages SET text = NULL WHERE direction = 'in' AND text IS NOT NULL AND created_at < ?").bind(now - MESSAGE_RETENTION_MS),
    core.db.prepare("DELETE FROM messages WHERE created_at < ?").bind(now - 30 * DAY),
    core.db.prepare("DELETE FROM deliveries WHERE at < ?").bind(now - 7 * DAY),
    core.db.prepare("DELETE FROM prompts WHERE expires_at < ?").bind(now - 7 * DAY),
    core.db.prepare("DELETE FROM questions WHERE expires_at < ?").bind(now - 30 * DAY),
    core.db.prepare("DELETE FROM prompt_keys WHERE expires_at < ?").bind(now),
    core.db.prepare("DELETE FROM lifecycle_events WHERE at < ?").bind(now - 30 * DAY),
    core.db.prepare("DELETE FROM install_states WHERE expires_at < ?").bind(now),
  ]);
  return { expired: stale.length };
}
