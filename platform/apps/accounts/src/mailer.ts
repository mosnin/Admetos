/**
 * Outbound email behind a port. Accounts only ever sends two kinds of
 * message (a code: sign-in, verification or password reset; an invitation),
 * so the port is one call. Vendor details stay in the adapter.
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
  EMAIL?: { send(message: { from: string; to: string; subject: string; text: string; html?: string }): Promise<{ messageId: string }> };
  /** Postmark server token. Secret binding. */
  POSTMARK_TOKEN?: string;
  /** Sender, e.g. "Admetos <accounts@example.com>". Must be verified with the configured provider. */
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

/** Local development only: prints the message, codes and links included, to the console. */
export function consoleMailer(): Mailer {
  return {
    async send(mail) {
      console.info(`[mail] to=${mail.to} tag=${mail.tag} subject=${mail.subject}\n${mail.text}`);
    },
  };
}

/** Refuses every message. Codes and links that grant access are never written to a production log. */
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

/** Prefer the scoped Worker binding. A failed send must never trigger a duplicate delivery. */
export function mailerFromEnv(env: MailEnv): Mailer {
  const { EMAIL, MAIL_FROM } = env;
  if (EMAIL && MAIL_FROM) {
    return {
      async send({ to, subject, text, html }) {
        const result = await EMAIL.send({ from: MAIL_FROM, to, subject, text, ...(html ? { html } : {}) }).catch(() => null);
        if (!result?.messageId) throw new Error("Email delivery failed");
      },
    };
  }
  if (env.POSTMARK_TOKEN && env.MAIL_FROM) return postmarkMailer({ token: env.POSTMARK_TOKEN, from: env.MAIL_FROM });
  if (isLocalIssuer(env.ISSUER)) return consoleMailer();
  const missing = [!env.POSTMARK_TOKEN && "the POSTMARK_TOKEN secret", !env.MAIL_FROM && "the MAIL_FROM var"].filter(Boolean).join(" and ");
  return unconfiguredMailer(`set ${missing}`);
}

/** Email codes: 6 digits, good for 10 minutes and 5 tries. */
export const CODE_LENGTH = 6;
export const CODE_TTL_SECONDS = 600;
export const CODE_ATTEMPTS = 5;

/** What a code is for: Better Auth's sign-in, email verification or password reset OTP, or confirming an account's deletion (app.ts). */
export type CodePurpose = "sign-in" | "email-verification" | "forget-password" | "delete-account";

const CODE_USE: Record<CodePurpose, { use: string; ignore: string; tag: string }> = {
  "sign-in": { use: "Enter it to sign in to Admetos.", ignore: "If you didn't try to sign in, you can ignore this email.", tag: "sign-in-code" },
  "email-verification": {
    use: "Enter it to confirm your email address for Admetos.",
    ignore: "If you didn't ask for this, you can ignore this email.",
    tag: "verify-code",
  },
  "forget-password": {
    use: "Enter it to reset your Admetos password.",
    ignore: "If you didn't ask for this, you can ignore this email.",
    tag: "reset-code",
  },
  "delete-account": {
    use: "Enter it to delete your Admetos account.",
    ignore: "If you didn't ask for this, someone else may be signed in as you. End the sessions you don't recognize on your account page.",
    tag: "delete-account-code",
  },
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

// Use semantic mail content in the recipient’s email client.
// Both messages work with remote content disabled.
function accountEmail(title:string, body:string, foot:string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body>
<div>
<p>Admetos</p>
<div>
${body}
</div>
<p>${foot}</p>
</div></body></html>`;
}

/**
 * A code by email. No links at all, in either body: there is nothing to click,
 * so nothing to phish. No images and no tracking.
 */
export function codeMail(to: string, code: string, purpose: CodePurpose): Mail {
  const { use, ignore, tag } = CODE_USE[purpose];
  const expiry = `It expires in ${CODE_TTL_SECONDS / 60} minutes.`;
  const c = escapeHtml(code);
  return {
    to,
    subject: `${code} is your Admetos code`,
    tag,
    text: `${code}\n\n${use} ${expiry}\n\n${ignore}\n`,
    html: accountEmail(`${c} is your Admetos code`,
      `<h1>Your verification code</h1>
<p>${c}</p>
<p>${escapeHtml(use)} ${escapeHtml(expiry)}</p>`,
      "Never share this code. " + escapeHtml(ignore)),
  };
}

/** Invitation lifetime: the organization plugin's default, 48 hours. */
export const INVITATION_TTL_SECONDS = 48 * 3600;

export function invitationMail(to: string, orgName: string, inviterName: string, url: string): Mail {
  return {
    to,
    subject: `Join ${orgName} on Admetos`,
    tag: "invitation",
    html: accountEmail("Workspace invitation",
      `<h1>Join ${escapeHtml(orgName)}</h1>
<p>${escapeHtml(inviterName)} invited you to a shared workspace on Admetos. Sign in with the address that received this email to review your role.</p>
<a href="${escapeHtml(url)}">Review invitation</a>
<p>The link expires in 48 hours.</p>`,
      "If you were not expecting this invitation, you can ignore it."),
    text: `${inviterName} invited you to ${orgName} on Admetos:\n\n${url}\n\nThe link expires in 48 hours. If you were not expecting this, ignore this email.\n`,
  };
}
