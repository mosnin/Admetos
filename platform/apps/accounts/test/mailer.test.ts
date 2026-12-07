import { afterEach, describe, expect, it, vi } from "vitest";
import { mailerFromEnv, postmarkMailer, recordingMailer, verificationMail } from "../src/mailer.js";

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
    await expect(mailerFromEnv({ ISSUER: "https://accounts.admetos.com" }).send(mail)).rejects.toThrow(
      "email is not configured: set the POSTMARK_TOKEN secret and the MAIL_FROM var",
    );
    await expect(mailerFromEnv({ ISSUER: "https://accounts.admetos.com", POSTMARK_TOKEN: "t" }).send(mail)).rejects.toThrow(/MAIL_FROM/);
    expect(info).not.toHaveBeenCalled();
  });

  it("uses Postmark when both the token and the sender are set", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    await mailerFromEnv({ ISSUER: "https://accounts.admetos.com", POSTMARK_TOKEN: "t", MAIL_FROM: "a@example.com" }).send(mail);
    expect(fetch).toHaveBeenCalledWith("https://api.postmarkapp.com/email", expect.objectContaining({ method: "POST" }));
  });
});

describe("messages", () => {
  it("records what it sends and says the link expires in an hour", async () => {
    const mailer = recordingMailer();
    await mailer.send(verificationMail("ada@example.com", "https://x/verify-email?token=t"));
    expect(mailer.sent[0]).toMatchObject({ to: "ada@example.com", tag: "verify-email" });
    expect(mailer.sent[0]!.text).toContain("expires in 1 hour");
  });
});
