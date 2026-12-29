import { hmacSha256Hex } from "./util.js";
export const recipientKey = (secret: string, email: string) => hmacSha256Hex(secret, "files.blocked:" + email.toLowerCase());

/** Mail is off unless an operator supplies a dedicated secret and either
 * a private mail service or a transactional sender. No link, address book,
 * file name, message or tenant identifier is sent with a visitor code. */
export interface VisitorService {
  origin: string;
  secret: string;
  send(to: string, code: string): Promise<void>;
}
export interface VisitorEnv {
  FILES_VISITOR_SECRET?: string;
  FILES_VISITOR_ORIGIN?: string;
  FILES_VISITOR_MAIL?: Pick<Fetcher, "fetch">;
  FILES_VISITOR_POSTMARK_TOKEN?: string;
  FILES_VISITOR_FROM?: string;
}
export function visitorService(
  env: VisitorEnv & { PUBLIC_URL: string; DRIVE_URL_SECRET?: string; FILES_STORAGE_JURISDICTION?: string },
  request: typeof fetch = fetch,
): VisitorService | undefined {
  // A jurisdiction-specific environment requires its own review of any
  // new processor. Keep this optional delivery method off there.
  const key = env.FILES_VISITOR_SECRET;
  if (!key || key.length < 32 || key === env.DRIVE_URL_SECRET || env.FILES_STORAGE_JURISDICTION) return;
  const origin = env.FILES_VISITOR_ORIGIN ?? env.PUBLIC_URL;
  if (!URL.canParse(origin) || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) return;
  const port = env.FILES_VISITOR_MAIL,
    token = env.FILES_VISITOR_POSTMARK_TOKEN,
    from = env.FILES_VISITOR_FROM;
  if (!port && (!token || !from || !/^[^\r\n]{3,254}$/.test(from))) return;
  return {
    secret: key,
    origin,
    async send(to, code) {
      const subject = "Your Admetos Files verification code";
      const text = [
        "Use this code in the Admetos Files window where you requested it.",
        "",
        code,
        "",
        "It expires in ten minutes. Keep it private. Admetos will never ask you to send this code to someone.",
        "If you didn’t request access to a shared file, ignore this email.",
      ].join("\n");
      const init: RequestInit = { method: "POST", redirect: "error", signal: AbortSignal.timeout(8000) };
      const result = port
        ? await port.fetch("https://files-mail.internal/code", {
            ...init,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ to, subject, text }),
          })
        : await request("https://api.postmarkapp.com/email", {
            ...init,
            headers: { "content-type": "application/json", accept: "application/json", "x-postmark-server-token": token! },
            body: JSON.stringify({
              From: from,
              To: to,
              Subject: subject,
              TextBody: text,
              Tag: "files-visitor",
              MessageStream: "outbound",
              TrackOpens: false,
              TrackLinks: "None",
            }),
          });
      await result.body?.cancel();
      if (!result.ok) throw new Error("Delivery unavailable");
    },
  };
}
