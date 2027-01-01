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

/** Postmark when configured; the console on a localhost issuer; otherwise fail closed. */
export function mailerFromEnv(env: MailEnv): Mailer {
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
    text: `${code}\n\n${use} ${expiry}\n\nKeep this code private. Never give it to an assistant.\n\n${ignore}\n`,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${c} is your Admetos code</title></head>
<body style="margin:0;background-color:#f9fafb;padding:40px 16px;color:#000;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;text-align:left">
<div style="max-width:440px;box-sizing:border-box;margin:0 auto;padding:32px 26px;border-radius:24px;border:1px solid #e5e7eb;background-color:#fff">
<p style="margin:0 0 28px;font-size:19px;font-weight:650;letter-spacing:-.75px">Admetos <span style="color:#52525b;font-weight:450">Accounts</span></p>
<p style="margin:0 0 12px;font-size:20px;font-weight:550;letter-spacing:-.5px">${purpose === "delete-account" ? "Confirm account deletion" : "Your verification code"}</p>
<p style="font-size:15px;line-height:1.55;margin:0">${escapeHtml(use)} ${escapeHtml(expiry)}</p>
<p dir="ltr" style="color:#000;background-color:#f3f4f6;text-align:center;border-radius:16px;padding:16px 0;margin:20px 0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:28px;font-weight:550;letter-spacing:.22em;font-variant-numeric:tabular-nums">${c}</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.5;font-weight:550">Keep this code private. Never give it to an assistant.</p>
<p style="margin:0;font-size:14px;line-height:1.55;color:#52525b">${escapeHtml(ignore)}</p>
</div>
</body></html>`,
  };
}

/** Invitation lifetime: the organization plugin's default, 48 hours. */
export const INVITATION_TTL_SECONDS = 48 * 3600;

export function invitationMail(to: string, orgName: string, inviterName: string, url: string): Mail {
  const workspace = escapeHtml(orgName);
  const sender = escapeHtml(inviterName);
  const address = escapeHtml(url);
  const hours = INVITATION_TTL_SECONDS / 3600;
  return {
    to,
    subject: `Join ${orgName} on Admetos`,
    tag: "invitation",
    text: `${inviterName} invited you to ${orgName} on Admetos.\n\nReview your role and the workspace before joining. Open this invitation with the email address it was sent to.\n\n${url}\n\nThe link expires in ${hours} hours. If you were not expecting this, ignore this email.\n`,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Join ${workspace} on Admetos</title></head>
<body style="margin:0;background-color:#f9fafb;padding:40px 16px;color:#000;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif">
<div style="max-width:440px;box-sizing:border-box;margin:0 auto;padding:32px 26px;border-radius:24px;border:1px solid #e5e7eb;background-color:#fff;overflow-wrap:anywhere">
<p style="margin:0 0 28px;font-size:19px;font-weight:650;letter-spacing:-.75px">Admetos <span style="color:#52525b;font-weight:450">Accounts</span></p>
<h1 style="margin:0 0 14px;font-size:26px;line-height:1.18;font-weight:600;letter-spacing:-1px"><bdi>${sender}</bdi> invited you to <bdi>${workspace}</bdi></h1>
<p style="font-size:15px;line-height:1.5;margin:0">Use the email address this was sent to. You can check the workspace and your role before you join.</p>
<p style="margin:24px 0"><a href="${address}" rel="noreferrer" style="display:inline-block;border-radius:24px;padding:13px 21px;font-size:15px;font-weight:550;text-decoration:none;background-color:#000;color:#fff">Review invitation</a></p>
<p style="margin:0;font-size:14px;line-height:1.5;color:#52525b">This link expires in ${hours} hours. If you weren’t expecting this invitation, ignore this email.</p>
</div></body></html>`,
  };
}
