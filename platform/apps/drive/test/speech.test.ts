import { describe, it, expect } from "vitest";
import { command } from "../src/commands.js";
import { writeFile, share } from "../src/drive.js";
import { world, person, ADA, BOB, ORG, text } from "./harness.js";

const sample = text("RIFF....WAVEsample");
const valid = [{ start: 100, end: 1200, text: "Good morning" }];
const answer = (body: unknown = valid, length?: number) => {
  const data = JSON.stringify(body);
  return new Response(data, { headers: { "content-type": "application/json", "content-length": String(length ?? text(data).length) } });
};
async function recording() {
  const w = world(),
    d = w.drive,
    p = person(ADA);
  const record = { space: { kind: "private" as const, userId: ADA }, name: "Meeting.wav", bytes: sample, mediaType: "audio/wav" };
  const file = await writeFile(d, p, record);
  const args = { id: file.id, version: file.versionId };
  const info = { op: "speechInfo" as const, ...args };
  const action = { op: "transcribe" as const, ...args, actor: { person: ADA, workspace: ORG }, language: "en" as const, consent: true as const };
  return { d, w, p, record, file, args, action, info };
}
describe("Private speech drafts", () => {
  it("sends only approved recording bytes and language after explicit consent, with no retained transcript", async () => {
    const { d, w, p, info, args, action } = await recording();
    expect(await command(d, p, info)).toEqual({ languages: [] });
    let calls = 0;
    d.speech = {
      fetch: async (url, init) => {
        calls++;
        expect(url).toBe("https://speech.internal/transcribe");
        expect(init?.headers).toEqual({ "content-type": "audio/wav", "x-files-length": String(sample.length), "x-files-language": "en" });
        expect(new Uint8Array(await new Response(init?.body).arrayBuffer())).toEqual(sample);
        return answer();
      },
    };
    expect(await command(d, p, info)).toMatchObject({ languages: expect.arrayContaining(["en", "de", "es", "nl"]) });
    await expect(command(d, p, { ...action, actor: { person: BOB, workspace: ORG } })).rejects.toMatchObject({ code: "not_found" });
    await expect(command(d, p, { ...action, consent: false as true })).rejects.toMatchObject({ code: "invalid" });
    expect(calls).toBe(0);
    expect(await command(d, p, action)).toEqual(valid);
    expect(calls).toBe(1);
    expect(await command(d, p, { op: "captions", ...args })).toEqual([]);
    expect(w.audit().at(-1)).toMatchObject({ action: "file.transcription_requested" });
    expect(JSON.stringify(w.raw.prepare("SELECT detail FROM audit_log").all())).not.toContain("Good morning");
  });
  it("rejects revoked or expired access and stale versions before returning generated text", async () => {
    const { d, p, w, record, file, action } = await recording();
    const b = person(BOB);
    const request = { ...action, actor: { ...action.actor, person: BOB } };
    d.speech = {
      fetch: async () => {
        w.clock.t += 600001;
        return answer();
      },
    };
    await expect(command(d, b, request)).rejects.toMatchObject({ code: "not_found" });
    await share(d, p, file.id, {
      role: "editor",
      grantee: { kind: "person", userId: BOB },
      expiresAt: new Date(w.clock.t + 600000).toISOString(),
    });
    await expect(command(d, b, request)).rejects.toMatchObject({ code: "not_found" });
    expect(w.audit().filter((a) => a.action === "file.transcription_requested")).toHaveLength(1);
    d.speech = {
      fetch: async () => {
        await writeFile(d, p, { ...record, bytes: text("RIFF....WAVE2"), replaceFileId: file.id });
        return answer();
      },
    };
    await expect(command(d, p, action)).rejects.toMatchObject({ code: "not_found" });
  });
  it("refuses malformed, oversized, out-of-order or empty output and limits processing requests", async () => {
    const { d, p, action } = await recording();
    const bad = [
      answer([]),
      answer([...valid, ...valid]),
      answer([{ start: 0, end: 241000, text: "Over" }]),
      answer([{ start: 0, end: 100, text: "Bad --> injection" }]),
      answer(valid, 2),
      answer(valid, 280000),
    ];
    for (const response of bad) {
      d.speech = { fetch: async () => response };
      await expect(command(d, p, action)).rejects.toMatchObject({ code: "unavailable" });
    }
    d.speech = { fetch: async () => answer() };
    await expect(command(d, p, action)).rejects.toMatchObject({ code: "rate_limited" });
  });
});
