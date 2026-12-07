/**
 * Outbound email behind a port. Accounts only ever sends three messages (verify
 * an address, reset a password, join an org), so the port is one call. Vendor
 * details stay in the adapter.
 */

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Category for the provider's reporting, e.g. "verify-email". */
  tag: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export interface MailEnv {
  ISSUER: string;
  /** Postmark server token. Secret binding. */
  POSTMARK_TOKEN?: string;
  /** Sender, e.g. "Admetos <accounts@example.com>". Must be a Postmark sender signature. */
  MAIL_FROM?: string;
}

const POSTMARK_URL = "https://api.postmarkapp.com/email";
const POSTMARK_TIMEOUT_MS = 10_000;

/** Postmark's transactional API over plain fetch, on the "outbound" stream. */
export function postmarkMailer(opts: { token: string; from: string; fetch?: typeof fetch }): Mailer {
  const doFetch = opts.fetch ?? fetch;
  return {
    async send(mail) {
      const res = await doFetch(POSTMARK_URL, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-postmark-server-token": opts.token,
        },
        body: JSON.stringify({
          From: opts.from,
          To: mail.to,
          Subject: mail.subject,
          TextBody: mail.text,
          ...(mail.html ? { HtmlBody: mail.html } : {}),
          Tag: mail.tag,
          MessageStream: "outbound",
        }),
        signal: AbortSignal.timeout(POSTMARK_TIMEOUT_MS),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { ErrorCode?: number; Message?: string } | null;
        throw new Error(`postmark refused the message (${res.status}${body?.ErrorCode !== undefined ? `, code ${body.ErrorCode}` : ""}): ${body?.Message ?? res.statusText}`);
      }
    },
  };
}

/** Keeps every message in memory. Tests read `sent`. */
export function recordingMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return {
    sent,
    async send(mail) {
      sent.push(mail);
    },
  };
}

/** Local development only: prints the message, links included, to the console. */
export function consoleMailer(): Mailer {
  return {
    async send(mail) {
      console.info(`[mail] to=${mail.to} tag=${mail.tag} subject=${mail.subject}\n${mail.text}`);
    },
  };
}

/** Refuses every message. Links that grant access are never written to a production log. */
export function unconfiguredMailer(reason: string): Mailer {
  return {
    async send() {
      throw new Error(`email is not configured: ${reason}`);
    },
  };
}

export function isLocalIssuer(issuer: string): boolean {
  const host = new URL(issuer).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/** Postmark when configured; the console on a localhost issuer; otherwise fail closed. */
export function mailerFromEnv(env: MailEnv): Mailer {
  if (env.POSTMARK_TOKEN && env.MAIL_FROM) return postmarkMailer({ token: env.POSTMARK_TOKEN, from: env.MAIL_FROM });
  if (isLocalIssuer(env.ISSUER)) return consoleMailer();
  const missing = [!env.POSTMARK_TOKEN && "the POSTMARK_TOKEN secret", !env.MAIL_FROM && "the MAIL_FROM var"].filter(Boolean).join(" and ");
  return unconfiguredMailer(`set ${missing}`);
}

export function verificationMail(to: string, url: string): Mail {
  return {
    to,
    subject: "Verify your email",
    tag: "verify-email",
    text: `Confirm this address for your Admetos account:\n\n${url}\n\nThe link expires in 1 hour. If you did not create an account, ignore this email.\n`,
  };
}

export function resetPasswordMail(to: string, url: string): Mail {
  return {
    to,
    subject: "Reset your password",
    tag: "reset-password",
    text: `Choose a new password for your Admetos account:\n\n${url}\n\nThe link expires in 1 hour and signs you out everywhere. If you did not ask for this, ignore this email.\n`,
  };
}

/** Invitation lifetime: the organization plugin's default, 48 hours. */
export const INVITATION_TTL_SECONDS = 48 * 3600;

export function invitationMail(to: string, orgName: string, inviterName: string, url: string): Mail {
  return {
    to,
    subject: `Join ${orgName} on Admetos`,
    tag: "invitation",
    text: `${inviterName} invited you to ${orgName} on Admetos:\n\n${url}\n\nThe link expires in 48 hours. If you were not expecting this, ignore this email.\n`,
  };
}
