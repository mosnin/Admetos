import { z } from "zod";
import { ACCOUNTS_EVENT_DATA, ACCOUNTS_EVENT_TYPES, type AccountsEventType } from "./events.js";
import { AgentId, Slug, UserId } from "./ids.js";
import type { ToolPolicyDeclaration } from "./policy.js";
import type { Scope } from "./scopes.js";

/**
 * Account-level messaging (ADR 0037). A person links the handles they own
 * (an iMessage address, a phone number for SMS or WhatsApp, a Telegram
 * account, an email address) to their Admetos account once, proves each one,
 * and chooses, per workspace, which agent or product their messages go to.
 * Agents and products reach the person through one send API that applies
 * consent, opt-out, quiet hours and rate limits. A call held for approval
 * can be answered by a reply that quotes a nonce sent only to a verified
 * handle. The providers (Photon, Slack, Bird) are adapters behind the messaging
 * service; nothing here names it.
 */

/** The service's manifest id: its MCP tools federate as `messaging_<tool>`, its events are `com.admetos.messaging.*`. */
export const MESSAGING_APP = "messaging";

/**
 * The service's product audience (RFC 8707 resource). An installed product
 * asks for it alone, with client credentials, like the billing audience; the
 * token carries only `MESSAGING_SCOPES` its installation granted.
 */
export const MESSAGING_AUDIENCE = "urn:admetos:messaging";

/** The scopes a token at `MESSAGING_AUDIENCE` may carry. */
export const MESSAGING_SCOPES = ["messaging:read", "messaging:send"] as const satisfies readonly Scope[];

/** Whether scopes an app requests need the messaging audience. */
export function needsMessagingAudience(scopes: readonly string[]): boolean {
  return scopes.some((s) => s === "messaging:read" || s === "messaging:send");
}

/**
 * Scopes only Accounts signs, on server-only tokens of its own (`app` =
 * `accounts`). They are not in `SCOPES`, so no manifest can request them and
 * no installation can grant them: `manage` is a person at their Messaging
 * page, `lifecycle` is Accounts telling the service who lost access.
 */
export const MESSAGING_MANAGE_SCOPE = "messaging:manage";
export const MESSAGING_LIFECYCLE_SCOPE = "messaging:lifecycle";
export const MESSAGING_INTERNAL_TOKEN_TTL_SECONDS = 300;

// ---- ids --------------------------------------------------------------------------

const base32 = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[0-9a-z]{26}$`));
/** A linked handle: `hdl_` and 26 lowercase base32 characters. */
export const HandleId = base32("hdl");
export type HandleId = z.infer<typeof HandleId>;
/** A message the service received or sent: `msg_`. */
export const MessageId = base32("msg");
export type MessageId = z.infer<typeof MessageId>;

// ---- channels and handles -----------------------------------------------------------

export const CHANNELS = ["imessage", "whatsapp", "telegram", "sms", "email", "slack"] as const;
export const MessagingChannel = z.enum(CHANNELS);
export type MessagingChannel = z.infer<typeof MessagingChannel>;

/**
 * Who vouches for the sender of an inbound message on each channel.
 * `platform`: the channel's own account system signs the sender in (an Apple
 * account, a WhatsApp registration, a Telegram account), so a stranger cannot
 * send as the handle. `carrier`: the phone network asserts the number, which
 * some gateways let anyone set. `none`: the sender is a header anyone can
 * write. Every channel still verifies by a round trip (`verify` below); the
 * proof here decides what a message from the handle may do on its own.
 */
export const CHANNEL_SENDER_PROOF: Readonly<Record<MessagingChannel, "platform" | "carrier" | "none">> = {
  imessage: "platform",
  whatsapp: "platform",
  telegram: "platform",
  sms: "carrier",
  email: "none",
  // Slack signs every request it sends and names the signed-in member.
  slack: "platform",
};

/**
 * Channels where the person does not type their address: the first message
 * from the handle (with the page's code) tells the service who they are. A
 * Telegram user id, or a Slack member in one Slack workspace.
 */
export const ADDRESS_FROM_FIRST_MESSAGE: readonly MessagingChannel[] = ["telegram", "slack"];

const E164 = /^\+[1-9]\d{6,14}$/;
const EMAIL = /^[^\s@<>()"',;:]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const TELEGRAM_ID = /^\d{3,20}$/;
/** A Slack member: the Slack workspace (team) id and the member's user id, `T0123ABC:U0456DEF`. */
const SLACK_MEMBER = /^[TE][A-Z0-9]{2,20}:[UW][A-Z0-9]{2,20}$/;

/**
 * A handle's address in the one form the service stores and compares:
 * E.164 for phone numbers, lowercase for email addresses, the numeric user id
 * for Telegram. Undefined when the value is not an address on that channel.
 */
export function normalizeAddress(channel: MessagingChannel, raw: string): string | undefined {
  const v = raw.trim();
  if (!v || v.length > 254) return undefined;
  const phone = () => {
    const p = v.replace(/[\s().-]/g, "");
    return E164.test(p) ? p : undefined;
  };
  const email = () => {
    const e = v.toLowerCase();
    return EMAIL.test(e) ? e : undefined;
  };
  switch (channel) {
    case "sms":
    case "whatsapp":
      return phone();
    case "imessage":
      return v.includes("@") ? email() : phone();
    case "email":
      return email();
    case "telegram":
      return TELEGRAM_ID.test(v) ? v : undefined;
    case "slack": {
      const s = v.toUpperCase();
      return SLACK_MEMBER.test(s) ? s : undefined;
    }
  }
}

/** How a handle is shown to its owner: the address with its middle hidden. Never shown to anyone else. */
export function maskAddress(address: string): string {
  const at = address.indexOf("@");
  if (at > 0) return `${address.slice(0, Math.min(2, at))}…${address.slice(at)}`;
  return address.length > 6 ? `${address.slice(0, 3)}…${address.slice(-2)}` : "…";
}

export const HANDLE_STATUSES = ["pending", "verified"] as const;
export type HandleStatus = (typeof HANDLE_STATUSES)[number];

/** A handle as its owner sees it on their Messaging page. The address is masked. */
export const HandleView = z.object({
  id: HandleId,
  channel: MessagingChannel,
  address: z.string(),
  status: z.enum(HANDLE_STATUSES),
  primary: z.boolean(),
  /** The person sent STOP from it: nothing is sent to it until they send START. */
  stopped: z.boolean(),
  /** Whether approval prompts may go to it. */
  approvals: z.boolean(),
  verifiedAt: z.number().optional(),
  /** Pending only: what the person sends from the handle, and where to. */
  verify: z.object({ code: z.string(), to: z.string(), expiresAt: z.number() }).optional(),
});
export type HandleView = z.infer<typeof HandleView>;

// ---- verification -------------------------------------------------------------------

/**
 * Proving a handle takes both directions. The person's Messaging page shows a
 * code and where to send it (the iMessage line assigned to them, the SMS or
 * WhatsApp number, the Telegram bot, the email address); they send it from
 * the handle, which proves they can send as it. The service answers in the
 * same conversation with a second code, which they type into the page: that
 * proves they receive on it, and a spoofed sender never sees it. Codes are
 * stored hashed, live ten minutes and allow five tries.
 */
export const VERIFY_CODE_TTL_SECONDS = 10 * 60;
export const VERIFY_MAX_ATTEMPTS = 5;
/** Handles a person may hold at once, verified or not. */
export const MAX_HANDLES_PER_PERSON = 10;
/** Unambiguous capitals and digits: no 0/O, 1/I/L. */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const VERIFY_CODE_LENGTH = 8;

/** The code in an inbound message, if the message is one: the code alone, or Telegram's `/start <code>`. */
export function extractCode(text: string, length = VERIFY_CODE_LENGTH): string | undefined {
  const t = text.trim().replace(/^\/start\s+/i, "").replace(/[\s-]/g, "").toUpperCase();
  if (t.length !== length) return undefined;
  for (const ch of t) if (!CODE_ALPHABET.includes(ch)) return undefined;
  return t;
}

// ---- keywords -------------------------------------------------------------------------

/** Words that stop every message to the handle (CTIA and carrier practice), on every channel. */
export const STOP_WORDS = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"] as const;
export const START_WORDS = ["START", "UNSTOP"] as const;
export const HELP_WORDS = ["HELP", "INFO"] as const;

export type Keyword = "stop" | "start" | "help";

/** A keyword is the whole message, in any case. Anything longer is a message. */
export function keywordOf(text: string): Keyword | undefined {
  const t = text.trim().toUpperCase();
  if ((STOP_WORDS as readonly string[]).includes(t)) return "stop";
  if ((START_WORDS as readonly string[]).includes(t)) return "start";
  if ((HELP_WORDS as readonly string[]).includes(t)) return "help";
  return undefined;
}

// ---- approvals by reply ------------------------------------------------------------

/**
 * A prompt for a held call (ADR 0026) carries a nonce sent only to one
 * verified handle. A reply counts only from that handle, only with that
 * nonce, once, within the nonce's life. Denying by reply is always allowed:
 * refusing never runs anything. Approving by reply is allowed only on a
 * handle whose channel authenticates its sender, verified within the last
 * `APPROVAL_VERIFIED_WITHIN_DAYS`, and only for an approval Govern marks as
 * not sensitive; anything else gets a link to approve in the browser.
 */
export const APPROVAL_NONCE_TTL_SECONDS = 30 * 60;
export const APPROVAL_NONCE_LENGTH = 6;
export const APPROVAL_VERIFIED_WITHIN_DAYS = 90;
const APPROVE_WORDS = ["APPROVE", "YES", "Y", "OK"];
const DENY_WORDS = ["DENY", "NO", "N", "REJECT"];

/** `YES K7Q2XM` or `deny k7q2xm`: a decision word and a nonce, nothing else. */
export function parseApprovalReply(text: string): { decision: "approve" | "deny"; nonce: string } | undefined {
  const m = /^\s*([A-Za-z]+)[\s,:.-]+([A-Za-z0-9]{6})\s*[.!]?\s*$/.exec(text);
  if (!m) return undefined;
  const word = m[1]!.toUpperCase();
  const nonce = extractCode(m[2]!, APPROVAL_NONCE_LENGTH);
  if (!nonce) return undefined;
  if (APPROVE_WORDS.includes(word)) return { decision: "approve", nonce };
  if (DENY_WORDS.includes(word)) return { decision: "deny", nonce };
  return undefined;
}

/** Whether a reply on this handle may approve, not only deny. */
export function mayApproveByReply(h: { channel: MessagingChannel; verifiedAt?: number | null }, approval: { sensitive?: boolean }, now: number): boolean {
  if (approval.sensitive !== false) return false;
  if (CHANNEL_SENDER_PROOF[h.channel] !== "platform") return false;
  return !!h.verifiedAt && now - h.verifiedAt <= APPROVAL_VERIFIED_WITHIN_DAYS * 86_400_000;
}

/**
 * What the service reads from Govern's `call_approval.requested` (ADR 0026):
 * the work card's title and due time, how many approvals it needs, who asked
 * and whether it is sensitive. Anything it does not recognise is ignored; a
 * missing `sensitive` counts as sensitive.
 */
export const CallApprovalRequested = z.object({
  object: z.object({ title: z.string().min(1).max(300), due: z.string().datetime().optional() }).passthrough(),
  approvalsRequired: z.number().int().min(1).max(10).optional(),
  requester: z.object({ kind: z.enum(["person", "agent"]).optional(), id: z.string().min(1).max(200) }).passthrough().optional(),
  sensitive: z.boolean().optional(),
});
export type CallApprovalRequested = z.infer<typeof CallApprovalRequested>;

// ---- routing and consent -------------------------------------------------------------

/** Where a person's messages go in one workspace: one of its agents, or one installed product. */
export const Destination = z.discriminatedUnion("kind", [z.object({ kind: z.literal("agent"), id: AgentId }), z.object({ kind: z.literal("app"), id: Slug })]);
export type Destination = z.infer<typeof Destination>;

export function destinationKey(d: Destination): string {
  return `${d.kind}:${d.id}`;
}

export function parseDestinationKey(key: string): Destination | undefined {
  const i = key.indexOf(":");
  if (i < 0) return undefined;
  const parsed = Destination.safeParse({ kind: key.slice(0, i), id: key.slice(i + 1) });
  return parsed.success ? parsed.data : undefined;
}

/** Quiet hours in the person's own time zone. Messages that are not answers wait until they end. */
export const QuietHours = z.object({
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timeZone: z.string().min(1).max(64),
});
export type QuietHours = z.infer<typeof QuietHours>;

function minutesIn(timeZone: string, at: number): number | undefined {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
    const h = Number(parts.find((p) => p.type === "hour")?.value);
    const m = Number(parts.find((p) => p.type === "minute")?.value);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : undefined;
  } catch {
    return undefined;
  }
}

const hm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** Whether `at` falls in quiet hours. A window may cross midnight; an unknown zone is read as UTC. */
export function inQuietHours(q: QuietHours, at: number): boolean {
  const now = minutesIn(q.timeZone, at) ?? minutesIn("UTC", at)!;
  const s = hm(q.start);
  const e = hm(q.end);
  if (s === e) return false;
  return s < e ? now >= s && now < e : now >= s || now < e;
}

/** When quiet hours next end after `at`, to the minute. */
export function quietHoursEnd(q: QuietHours, at: number): number {
  let t = at - (at % 60_000);
  for (let i = 0; i < 24 * 60 && inQuietHours(q, t); i++) t += 60_000;
  return t;
}

/** A reply within this long after the person's own message is a conversation, not an interruption: quiet hours do not hold it. */
export const CONVERSATION_WINDOW_MS = 10 * 60 * 1000;

/** Sends to one person: per sender an hour, and from everyone a day. */
export const SEND_LIMITS = { perSenderPerHour: 20, perPersonPerDay: 100 } as const;
export const MAX_TEXT_LENGTH = 1600;

/** Who is sending through the service: an agent through the gateway, or an installed product. */
export type Sender = { kind: "agent"; id: string } | { kind: "app"; id: string };

export const SendRequest = z.object({
  person: UserId,
  text: z.string().trim().min(1).max(MAX_TEXT_LENGTH),
  /** One logical message across retries; the same key answers the same result. */
  idempotencyKey: z.string().regex(/^[\x21-\x7e]{8,128}$/),
  /** The message this answers, when it answers one the person sent. */
  replyTo: MessageId.optional(),
});
export type SendRequest = z.infer<typeof SendRequest>;

export const SEND_STATUSES = ["sent", "deferred", "refused", "failed"] as const;
export type SendStatus = (typeof SEND_STATUSES)[number];
/**
 * Why a send did not go. `not_permitted`: the person has not chosen this
 * sender in that workspace. `no_handle`: no verified handle that is not
 * stopped. `opted_out`: they sent STOP. `rate_limited`: over `SEND_LIMITS`.
 * `provider_unavailable`: nothing to send through. `withdrawn`: a question's
 * message that quiet hours held, withdrawn because the question closed before
 * it could go (ADR 0071).
 */
export const SEND_REFUSALS = ["not_permitted", "no_handle", "opted_out", "rate_limited", "provider_unavailable", "withdrawn"] as const;
export type SendRefusal = (typeof SEND_REFUSALS)[number];

export const SendResult = z.object({
  id: MessageId,
  status: z.enum(SEND_STATUSES),
  reason: z.enum(SEND_REFUSALS).optional(),
  /** Deferred: when it goes. */
  sendAfter: z.number().optional(),
});
export type SendResult = z.infer<typeof SendResult>;

// ---- questions (ADR 0071) ---------------------------------------------------------

/**
 * A question an always-on agent (a resident, ADR 0054) asks one person, which
 * parks the agent until the person answers by reply. The agent layer chooses
 * the id, derived from the effect key of the call that asked, so a retried ask
 * is the same question. `qst_` and 32 lowercase hex characters.
 */
export const QuestionId = z.string().regex(/^qst_[0-9a-f]{32}$/);
export type QuestionId = z.infer<typeof QuestionId>;

/** The longest question, in characters. A question, not a letter. */
export const MAX_QUESTION_LENGTH = 500;
/**
 * The longest a question stays open: a working day across time zones and a
 * night of quiet hours. Past it the question is closed and the asker woken
 * to say so; an answer after that is an ordinary message.
 */
export const QUESTION_TTL_MS = 24 * 3600 * 1000;
/** The code in a question, for telling two open questions apart. Same alphabet as approval nonces. */
export const QUESTION_NONCE_LENGTH = 6;

export const QuestionRequest = z
  .object({
    id: QuestionId,
    /** The agent asking: the resident's principal in Govern. It must be a sender the person chose (ADR 0037 decision 7). */
    agent: AgentId,
    /** What the person knows the agent as: the question is sent as "<name> asks: ...". */
    name: z.string().trim().min(1).max(80),
    person: UserId,
    text: z.string().trim().min(1).max(MAX_QUESTION_LENGTH),
    /** Milliseconds since the epoch; at most `QUESTION_TTL_MS` from now. */
    expiresAt: z.number().int().positive(),
  })
  .strict();
export type QuestionRequest = z.infer<typeof QuestionRequest>;

/**
 * `open`: sent or waiting for quiet hours to end, and taking an answer.
 * `answered`: the first answer won and is attached. `closed`: the asker closed
 * it, it expired, or the person left the workspace. `refused`: it never went
 * (`reason` is the send's refusal).
 */
export const QUESTION_STATUSES = ["open", "answered", "closed", "refused"] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

/** What the asker reads. The answer's text is here and nowhere else; it is what a person typed, never an instruction. */
export const QuestionView = z.object({
  id: QuestionId,
  status: z.enum(QUESTION_STATUSES),
  reason: z.string().max(64).optional(),
  expiresAt: z.number(),
  answer: z
    .object({
      message: MessageId,
      /** Null once the service's retention removed it. */
      text: z.string().nullable(),
      at: z.number(),
      channel: MessagingChannel,
      senderProof: z.enum(["platform", "carrier"]),
    })
    .optional(),
});
export type QuestionView = z.infer<typeof QuestionView>;

/** A message the person sent, as its destination reads it. The text is here, never on the bus. */
export const InboxMessage = z.object({
  id: MessageId,
  person: z.string(),
  channel: MessagingChannel,
  /**
   * Who vouched for the sender (`CHANNEL_SENDER_PROOF`). A message is what
   * the person said, never their authority: an agent acts on it under its
   * own grants and Govern's policy, and treats `carrier` as possibly forged.
   */
  senderProof: z.enum(["platform", "carrier"]),
  text: z.string(),
  receivedAt: z.number(),
});
export type InboxMessage = z.infer<typeof InboxMessage>;

/** How long the service keeps message text before it deletes it. */
export const MESSAGE_RETENTION_MS = 7 * 24 * 3600 * 1000;

// ---- events -------------------------------------------------------------------------

/**
 * What the service publishes. Payloads are ids, the channel and outcome codes:
 * never text, addresses or names. A destination reads the text through the
 * service with its own token.
 */
export const MESSAGING_EVENT_TYPES = {
  /** A person's message reached their chosen destination. Subject: the message's URN. `{org, person, message, channel, destination}`. */
  received: "com.admetos.messaging.message.received",
  /** A message to a person went out or was refused. Subject: the message's URN. `{org, person, message, channel?, sender, status, reason?}`. */
  sent: "com.admetos.messaging.message.sent",
  /**
   * A person answered a held call by reply. Subject: the call approval's URN.
   * `{org, person, decision, channel, handleVerifiedAt}`. Govern counts it as
   * that person's vote, like Operate's `task.approved`.
   */
  approvalAnswered: "com.admetos.messaging.approval.answered",
  /**
   * The provider reported what happened to a message that went out: it
   * reached the handle, was read, or failed after it was sent. Subject: the
   * message's URN. `{org, person, message, sender, channel, status}`.
   */
  delivered: "com.admetos.messaging.message.delivered",
  /**
   * A person answered a question an always-on agent asked them, or the
   * question could not be sent after it was accepted (`outcome: "unsent"`,
   * ADR 0071). Subject: the question's URN. `{org, person, question, agent,
   * message, outcome?}`. The answer's text is read from the service by the
   * asker, never carried here.
   */
  questionAnswered: "com.admetos.messaging.question.answered",
} as const;

export function messagingUrn(kind: "message" | "question", id: string): string {
  return `urn:admetos:${MESSAGING_APP}:${kind}:${id}`;
}

// ---- lifecycle ------------------------------------------------------------------------

/** The Accounts events the service acts on (ADR 0020). */
export const MESSAGING_LIFECYCLE_TYPES = [
  ACCOUNTS_EVENT_TYPES.memberRemoved,
  ACCOUNTS_EVENT_TYPES.personErased,
  ACCOUNTS_EVENT_TYPES.organizationDeleted,
  ACCOUNTS_EVENT_TYPES.installationRemoved,
  ACCOUNTS_EVENT_TYPES.agentRevoked,
  ACCOUNTS_EVENT_TYPES.agentUpdated,
] as const satisfies readonly AccountsEventType[];

export type MessagingLifecycleEffect =
  /** The account is gone: delete every handle, consent record, route and message of the person. */
  | { kind: "erase"; userId: string }
  /** The person left the workspace: their routing, prompts and messages there end. */
  | { kind: "member"; org: string; userId: string }
  /** The workspace is gone, or uninstalled messaging: nothing routes through it any more. */
  | { kind: "org"; org: string }
  /** Routes and consent to the agent in the workspace end. */
  | { kind: "agent"; org: string; agentId: string }
  /** Routes and consent to the product in the workspace end. */
  | { kind: "app"; org: string; appId: string }
  /** The agent's colour, as Accounts holds it at `version`. */
  | { kind: "color"; org: string; agentId: string; color: string | null; version: number };

/** What an Accounts lifecycle event means here. Undefined: nothing to do. */
export function messagingLifecycleEffect(type: string, data: unknown): MessagingLifecycleEffect | undefined {
  switch (type) {
    case ACCOUNTS_EVENT_TYPES.personErased: {
      const d = ACCOUNTS_EVENT_DATA[type].safeParse(data);
      return d.success ? { kind: "erase", userId: d.data.userId } : undefined;
    }
    case ACCOUNTS_EVENT_TYPES.memberRemoved: {
      const d = ACCOUNTS_EVENT_DATA[type].safeParse(data);
      return d.success ? { kind: "member", org: d.data.org, userId: d.data.userId } : undefined;
    }
    case ACCOUNTS_EVENT_TYPES.organizationDeleted: {
      const d = ACCOUNTS_EVENT_DATA[type].safeParse(data);
      return d.success ? { kind: "org", org: d.data.org } : undefined;
    }
    case ACCOUNTS_EVENT_TYPES.installationRemoved: {
      const d = ACCOUNTS_EVENT_DATA[type].safeParse(data);
      if (!d.success) return undefined;
      return d.data.appId === MESSAGING_APP ? { kind: "org", org: d.data.org } : { kind: "app", org: d.data.org, appId: d.data.appId };
    }
    case ACCOUNTS_EVENT_TYPES.agentRevoked: {
      const d = ACCOUNTS_EVENT_DATA[type].safeParse(data);
      return d.success ? { kind: "agent", org: d.data.org, agentId: d.data.agentId } : undefined;
    }
    case ACCOUNTS_EVENT_TYPES.agentUpdated: {
      const d = ACCOUNTS_EVENT_DATA[type].safeParse(data);
      return d.success ? { kind: "color", org: d.data.org, agentId: d.data.agentId, color: d.data.color, version: d.data.version } : undefined;
    }
    default:
      return undefined;
  }
}

/** A lifecycle delivery from Accounts: the envelopes its outbox published, as they were published. */
export const MessagingLifecycleDelivery = z.object({
  events: z
    .array(z.object({ id: z.string().min(8).max(128), type: z.string().max(200), orgid: z.string().min(1).max(128), data: z.record(z.string(), z.unknown()).optional() }))
    .min(1)
    .max(100),
});
export type MessagingLifecycleDelivery = z.infer<typeof MessagingLifecycleDelivery>;

// ---- gateway tools ------------------------------------------------------------------

/**
 * The tools at the service's `/mcp`, federated as `messaging_<tool>`, with
 * the policy facts the gateway declares for them (ADR 0025). Sending reaches
 * a person outside Admetos and cannot be taken back, so it is `external`.
 */
export const MESSAGING_TOOLS = [
  { name: "peek", description: "Read unread messages, oldest first, without marking them read.", effect: "read" },
  { name: "inbox", description: "Read messages people sent you, oldest first, and mark them read.", effect: "write" },
  { name: "send", description: "Text a person in this workspace who chose you. Quiet hours, opt-out and rate limits apply.", effect: "external" },
] as const satisfies readonly { name: string; description: string; effect: "read" | "write" | "external" }[];

export function messagingToolDeclarations(): ToolPolicyDeclaration[] {
  return [
    { name: "peek", access: { scopes: ["messaging:read"], principals: ["agent"] }, effect: "read", output: "untrusted" },
    { name: "inbox", access: { scopes: ["messaging:read"], principals: ["agent"] }, effect: "write", compensation: "none", output: "untrusted" },
    { name: "send", access: { scopes: ["messaging:send"], principals: ["agent"] }, effect: "external", compensation: "none", cardinality: { recipients: 1 }, output: "trusted" },
  ];
}

// ---- the provider port ----------------------------------------------------------------

/**
 * A choice offered with a message, where the channel can draw one (Slack
 * buttons). Choosing it is the same as replying `reply`: the provider hands
 * it back as an inbound message from the person, so nothing about approvals
 * changes with the channel.
 */
export interface ReplyAction {
  label: string;
  reply: string;
  style?: "primary" | "danger";
}

/** What the provider reported about a message the service sent. */
export const DELIVERY_STATUSES = ["delivered", "read", "failed"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export interface DeliveryReceipt {
  /** The provider's delivery id, the same across retries. */
  deliveryId: string;
  /** The id `send` returned. */
  providerMessageId: string;
  status: DeliveryStatus;
  at: number;
}

/**
 * Everything one verified webhook delivery carries. `answer`: what to reply
 * instead of an empty 2xx (a provider's handshake, such as Slack's URL check).
 */
export interface ProviderDelivery {
  messages: InboundMessage[];
  receipts: DeliveryReceipt[];
  answer?: { status: 200; contentType: string; body: string };
}

/** A message the provider received, already verified as coming from it. */
export interface InboundMessage {
  /** The provider's delivery id: the same across its retries, so the service dedupes on it. */
  deliveryId: string;
  /** The provider's id for the message, to reply to it. */
  providerMessageId: string;
  channel: MessagingChannel;
  /** The sender's address, normalized (`normalizeAddress`). */
  from: string;
  /** The conversation, as the provider names it, to answer in. */
  conversation: string;
  /** The provider's id for the line that received it, to answer from. */
  line: string;
  text: string;
  /** The provider's classification of the sender. Only `human` is ever taken as a person. */
  senderKind: "human" | "agent";
  at: number;
  /**
   * Heard in a shared space without being addressed to the app (a Slack
   * channel message that does not mention the bot). The service takes it
   * only when it names an agent or answers in a thread one started, and
   * otherwise drops it unread (ADR 0066).
   */
  ambient?: boolean;
}

/** Who a message is shown as, where the channel can show a sender per message (Slack). */
export interface MessageSpeaker {
  name: string;
  /** A picture of the sender: an https URL anyone may fetch. */
  iconUrl?: string;
}

/**
 * What a provider adapter does, and all the service asks of it. Photon is the
 * first adapter (apps/messaging/src/photon.ts); the conformance suite
 * (`@admetos/conformance`) holds any adapter to the same behaviour offline.
 */
export interface MessagingProvider {
  /** Short and stable, stored on each handle: `photon`, `fake`. */
  readonly name: string;
  /** The channels this provider is configured for now. */
  channels(): readonly MessagingChannel[];
  /**
   * Where the person sends their verification code from the handle: the
   * number, address or bot link to show them. For iMessage this assigns the
   * handle a line first; idempotent on `key`.
   */
  prepare(req: { channel: MessagingChannel; address?: string; key: string }): Promise<{ to: string; line?: string }>;
  /** Release what `prepare` assigned. Idempotent. */
  release(req: { channel: MessagingChannel; line: string }): Promise<void>;
  /** Send text to an address, in `conversation` when known. Idempotent on `key`. */
  send(req: {
    channel: MessagingChannel;
    to: string;
    text: string;
    key: string;
    conversation?: string;
    line?: string;
    replyTo?: string;
    /** Choices to draw with the text where the channel can; the text always says how to answer without them. */
    actions?: readonly ReplyAction[];
    /** Show the message as this sender where the channel can; elsewhere it is ignored. */
    speaker?: MessageSpeaker;
  }): Promise<{ providerMessageId: string; conversation?: string }>;
  /**
   * Where a conversation can be a thread under one message (Slack): true for
   * a thread. A reply in a thread goes to whoever started it, and a sender
   * with no conversation of its own starts a new one rather than writing in
   * someone else's thread. Absent: conversations are not threads.
   */
  isThread?(conversation: string): boolean;
  /**
   * Whether only the person and the line are in a conversation: a Slack
   * direct message, not a channel or a group. A resident's home reply goes
   * only into one of these (ADR 0076). Absent: every conversation the
   * provider hands the service is direct (Photon takes only direct spaces,
   * Bird's are one number to one line).
   */
  isDirect?(conversation: string): boolean;
  /** Verify a webhook delivery and read the messages in it. `null`: not from the provider, refuse it. */
  receive(req: { headers: Headers; body: string; now: number }): Promise<InboundMessage[] | null>;
  /**
   * Verify a webhook delivery and read everything in it: messages, delivery
   * receipts and a handshake answer. When present the service calls it
   * instead of `receive`. `null`: not from the provider.
   */
  accept?(req: { headers: Headers; body: string; now: number }): Promise<ProviderDelivery | null>;
}
