import { afterEach, describe, expect, it, vi } from "vitest";
import { mailerFromEnv, postmarkMailer, recordingMailer, codeMail } from "../src/mailer.js";

const mail = { to: "ada@example.com", subject: "Verify your email", text: "https://accounts.example/verify-email?token=t", tag: "verify-email" };

afterEach(() => vi.restoreAllMocks());

describe("postmark adapter", () => {
  it("posts to the outbound stream with the server token and a timeout", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ErrorCode: 0, Message: "OK" }), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    await postmarkMailer({ token: "server-token", from: "Admetos <accounts@example.com>", fetch }).send(mail);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://api.postmarkapp.com/email");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("x-postmark-server-token")).toBe("server-token");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      From: "Admetos <accounts@example.com>",
      To: "ada@example.com",
      Subject: "Verify your email",
      TextBody: mail.text,
      Tag: "verify-email",
      MessageStream: "outbound",
    });
  });

  it("throws when Postmark refuses the message", async () => {
    const fetch = (async () => new Response(JSON.stringify({ ErrorCode: 300, Message: "Invalid email request" }), { status: 422 })) as unknown as typeof globalThis.fetch;
    await expect(postmarkMailer({ token: "t", from: "a@example.com", fetch }).send(mail)).rejects.toThrow(/422, code 300\): Invalid email request/);
  });
});

describe("mailerFromEnv", () => {
  it("logs links to the console only on a localhost issuer", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await mailerFromEnv({ ISSUER: "http://localhost:8787" }).send(mail);
    expect(info).toHaveBeenCalledOnce();
    expect(String(info.mock.calls[0]![0])).toContain(mail.text);
  });

  it("fails closed with a clear error anywhere else", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await expect(mailerFromEnv({ ISSUER: "https://accounts.admetos.org" }).send(mail)).rejects.toThrow(
      "email is not configured: set the POSTMARK_TOKEN secret and the MAIL_FROM var",
    );
    await expect(mailerFromEnv({ ISSUER: "https://accounts.admetos.org", POSTMARK_TOKEN: "t" }).send(mail)).rejects.toThrow(/MAIL_FROM/);
    expect(info).not.toHaveBeenCalled();
  });

  it("uses Postmark when both the token and the sender are set", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    await mailerFromEnv({ ISSUER: "https://accounts.admetos.org", POSTMARK_TOKEN: "t", MAIL_FROM: "a@example.com" }).send(mail);
    expect(fetch).toHaveBeenCalledWith("https://api.postmarkapp.com/email", expect.objectContaining({ method: "POST" }));
  });
});

describe("messages", () => {
  it("sends a code with nothing to click: subject, code alone on the first line, expiry, and what to do if it wasn't you", async () => {
    const mailer = recordingMailer();
    await mailer.send(codeMail("ada@example.com", "042917", "sign-in"));
    const sent = mailer.sent[0]!;
    expect(sent).toMatchObject({ to: "ada@example.com", tag: "sign-in-code", subject: "042917 is your Admetos code" });
    expect(sent.text).toBe(
      "042917\n\nEnter it to sign in to Admetos. It expires in 10 minutes.\n\nIf you didn't try to sign in, you can ignore this email.\n",
    );
    expect(sent.html).toContain(">042917</p>");
    expect(sent.html).toContain("letter-spacing:8px");
    for (const body of [sent.text, sent.html!]) {
      expect(body).not.toMatch(/https?:|<a\b|<img\b|href=|src=/i);
    }
  });

  it("says what a verification code is for", () => {
    const mail = codeMail("ada@example.com", "123456", "email-verification");
    expect(mail.tag).toBe("verify-code");
    expect(mail.text).toContain("Enter it to confirm your email address for Admetos. It expires in 10 minutes.");
    expect(mail.text).toContain("If you didn't ask for this, you can ignore this email.");
  });

  it("sends a reset code in the same plain form, with nothing to click", () => {
    const mail = codeMail("ada@example.com", "305118", "forget-password");
    expect(mail).toMatchObject({ to: "ada@example.com", tag: "reset-code", subject: "305118 is your Admetos code" });
    expect(mail.text).toBe(
      "305118\n\nEnter it to reset your Admetos password. It expires in 10 minutes.\n\nIf you didn't ask for this, you can ignore this email.\n",
    );
    for (const body of [mail.text, mail.html!]) {
      expect(body).not.toMatch(/https?:|<a\b|<img\b|href=|src=/i);
    }
  });

  it("sends the HTML body to Postmark alongside the text", async () => {
    const calls: RequestInit[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      calls.push(init);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const mail = codeMail("ada@example.com", "123456", "sign-in");
    await postmarkMailer({ token: "t", from: "a@example.com", fetch }).send(mail);
    expect(JSON.parse(String(calls[0]!.body))).toMatchObject({ TextBody: mail.text, HtmlBody: mail.html, Tag: "sign-in-code" });
  });
});

describe("Cloudflare signup mail", () => {
  const settings = { ISSUER: "https://admetos.si", MAIL_FROM: "accounts@notify.admetos.si" };
  it("routes one code to the supplied recipient with the approved sender", async () => {
    const send = vi.fn(async () => ({ messageId: "accepted" }));
    const message = codeMail("ada@example.com", "100230", "sign-in");
    await mailerFromEnv({ ...settings, EMAIL: { send } }).send(message);
    expect(send).toHaveBeenCalledExactlyOnceWith({ from: settings.MAIL_FROM, to: message.to, subject: message.subject, text: message.text, html: message.html });
  });
  it("does not release provider details or use a fallback on failure", async () => {
    const send = vi.fn(async () => { throw new Error("provider detail"); });
    await expect(mailerFromEnv({ ...settings, EMAIL: { send } }).send(mail)).rejects.toThrow(/^Email delivery failed$/);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("requires a receipt before reporting success", async () => {
    const send = vi.fn(async () => ({ messageId: "" }));
    await expect(mailerFromEnv({ ...settings, EMAIL: { send } }).send(mail)).rejects.toThrow(/^Email delivery failed$/);
  });
});
