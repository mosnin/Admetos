/**
 * Email to guests (ADR 0078 decision 9), behind a port shaped like Accounts'
 * `Mailer` (`apps/accounts/src/mailer.ts`): one `send` call, vendor details in
 * the adapter. A guest gets exactly two kinds of message, a one-time code and
 * a notice that access was granted, refused or ended. Both are plain text
 * with no links, images or tracking. Members hear about pending decisions
 * through the Inbox, never from this port. Messaging (ADR 0037) cannot reach
 * a reviewer: it sends only to Admetos people who connected a handle.
 */
export interface GuestMail {
  to: string;
  subject: string;
  text: string;
  /** `guest-code` or `guest-notice`, for the provider's reporting. */
  tag: "guest-code" | "guest-notice";
}

export interface GuestMailer {
  send(mail: GuestMail): Promise<void>;
}

const POSTMARK_URL = "https://api.postmarkapp.com/email";
const POSTMARK_TIMEOUT_MS = 10_000;

/** Postmark's transactional API over plain fetch, on the "outbound" stream, with link and open tracking off. */
export function postmarkGuestMailer(opts: { token: string; from: string; fetch?: typeof fetch }): GuestMailer {
  const doFetch = opts.fetch ?? fetch;
  return {
    async send(mail) {
      const res = await doFetch(POSTMARK_URL, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", "x-postmark-server-token": opts.token },
        body: JSON.stringify({ From: opts.from, To: mail.to, Subject: mail.subject, TextBody: mail.text, Tag: mail.tag, MessageStream: "outbound", TrackOpens: false, TrackLinks: "None" }),
        signal: AbortSignal.timeout(POSTMARK_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`postmark refused the message (${res.status})`);
    },
  };
}

/** Keeps every message in memory. Tests read `sent`. */
export function recordingGuestMailer(): GuestMailer & { sent: GuestMail[]; down: boolean } {
  const m = {
    sent: [] as GuestMail[],
    down: false,
    async send(mail: GuestMail) {
      if (m.down) throw new Error("mailer down");
      m.sent.push(mail);
    },
  };
  return m;
}

export function codeMail(to: string, company: string, code: string): GuestMail {
  return {
    to,
    tag: "guest-code",
    subject: `Your code for ${company}'s security documents`,
    text: [`Your code is ${code}.`, "", "It works once and expires in 15 minutes.", `You asked to see security documents ${company} shares under NDA.`, "If you did not ask, ignore this message."].join("\n"),
  };
}

export function noticeMail(to: string, company: string, what: "granted" | "denied" | "ended"): GuestMail {
  const line = {
    granted: `${company} approved your request to see its security documents. Return to the page where you asked to read them.`,
    denied: `${company} did not approve your request to see its security documents.`,
    ended: `Your access to ${company}'s security documents has ended.`,
  }[what];
  return { to, tag: "guest-notice", subject: `Your request to ${company}`, text: line };
}
