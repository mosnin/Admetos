import { describe, expect, it, vi } from "vitest";
import { parseMessage, messageText } from "../src/pages/files/message-data";
import { attachmentArchive } from "../src/pages/files/message-reader";
import { archiveDirectory, top } from "../src/pages/files/archive-directory";
import { planUnpack } from "../src/pages/files/unpack";
import { family, previewAdvisory } from "../src/pages/files/support";
import { format, MiB } from "../src/pages/files/formats";
import { filesCalculation } from "../worker/files-calculation";
import type { DriveUsageView } from "../src/client/types";

const bytes = (str: string) => new TextEncoder().encode(str).buffer;
const envelope = [
  "From: =?UTF-8?Q?Ren=C3=A9e?= <sender@example.test>",
  "To: Reader <reader@example.test>",
  "Reply-To: archive@example.test",
  "Subject: =?UTF-8?Q?R=C3=A9sum=C3=A9?=",
  "Date: 12 Nov 2024 10:00:00 +0200",
  "MIME-Version: 1.0",
];
const multipart = (parts: string[]) =>
  bytes([...envelope, 'Content-Type: multipart/mixed; boundary="a1"', "", ...parts.map((p) => "--a1\r\n" + p), "--a1--", ""].join("\r\n"));
const part = (name: string, text: string) =>
  [
    "Content-Type: text/plain",
    'Content-Disposition: attachment; filename="' + name + '"',
    "Content-Transfer-Encoding: base64",
    "",
    btoa(text),
  ].join("\r\n");

describe("Saved messages in Files", () => {
  it("assembles plain and padded binary MIME parts without a Blob read in offline WebKit", async () => {
    const original = "A\u0000\u00ff".repeat(81000) + "!";
    const packet = multipart([
      "Content-Type: text/plain; charset=utf-8\r\n\r\nMeet at nine.\r\nBring a map.",
      part("Flight.bin", original),
      part("Empty.bin", ""),
    ]);
    const fail = vi.spyOn(Blob.prototype, "arrayBuffer").mockRejectedValue(new DOMException("Disconnected", "NotReadableError"));
    try {
      const view = await parseMessage(packet);
      expect(view.body).toBe("Meet at nine.\nBring a map.");
      expect(view.attachments).toHaveLength(2);
      expect(Buffer.from(view.attachments[0]!.bytes).equals(Buffer.from(original, "latin1"))).toBe(true);
      expect(view.attachments[1]!.bytes.byteLength).toBe(0);
      expect(fail).not.toHaveBeenCalled();
    } finally {
      fail.mockRestore();
    }
  });
  it("decodes charsets and headers with a literal plain-text body", async () => {
    const m = await parseMessage(
      bytes(
        [
          ...envelope,
          'Content-Type: text/plain; charset="iso-8859-1"',
          "Content-Transfer-Encoding: quoted-printable",
          "",
          "F=E9vrier =3Cnote=3E",
        ].join("\r\n"),
      ),
    );
    expect(m).toMatchObject({
      subject: "Résumé",
      date: "2024-11-12T08:00:00.000Z",
      from: "Renée <sender@example.test>",
      reply: "archive@example.test",
      to: "Reader <reader@example.test>",
      body: "Février <note>",
      converted: false,
      truncated: false,
    });
  });
  it("turns HTML into plain text without following references or passing active markup into the document", async () => {
    const html =
      '<head><title>Hidden</title></head><style>body{color:red}</style><p>First &amp; only</p><img src="https://tracker.invalid/"><p>See <a href="cid:secret">photos</a>.</p><form><input>Account</form><svg><text>svg</text></svg><script>fetch("evil")</script><p hidden>test</p>';
    const m = await parseMessage(bytes([...envelope, "Content-Type: text/html; charset=utf-8", "", html].join("\r\n")));
    expect(m.body).toBe("First & only\nSee photos.");
    expect(m.converted).toBe(true);
    expect(messageText("<table><tr><td>One</td><td>Two</td></tr><tr><td>三</td></tr></table>")).toBe("One\tTwo\n三");
    expect(() => messageText("<div>".repeat(90) + "deep")).toThrow();
  });
  it("keeps each attachment independent and gives unsafe, case-colliding and duplicate paths safe names", async () => {
    const message = await parseMessage(
      multipart([
        part("Memo.txt", "one"),
        part("MEMO.TXT", "two"),
        part("../Calendar", "three"),
        part("a:b", "four"),
        part("Memo.txt", "five"),
      ]),
    );
    const archive = attachmentArchive(message);
    const list = archiveDirectory(archive, top, 0);
    expect(list).toHaveLength(5);
    expect(list.every((r) => !r.issue && !r.folder)).toBe(true);
    expect(message.attachments.map((a) => a.name)).toEqual([
      "Memo.txt",
      "MEMO (2).TXT",
      "Attachment 3.bin",
      "Attachment 4.bin",
      "Memo (3).txt",
    ]);
    const plan = planUnpack(archive, "Archive.EML");
    expect(plan).toMatchObject({ folder: "Archive", bytes: 19 });
    const original = await archive.read("MEMO (2).TXT");
    original.fill(0);
    expect(new TextDecoder().decode(await archive.read("MEMO (2).TXT"))).toBe("two");
    await expect(archive.read("Memo.txt", 2)).rejects.toThrow();
    await expect(archive.read("Memo.txt", undefined, AbortSignal.abort())).rejects.toThrow();
    await archive.close();
    await expect(archive.read("Memo.txt")).rejects.toThrow();
  });
  it("treats forwarded messages as a separate file without mixing recipient lists", async () => {
    const m = await parseMessage(
      multipart(["Content-Type: message/rfc822\r\n\r\nSubject: forwarded\r\nTo: other@example.test\r\n\r\nInner body"]),
    );
    expect(m.body).not.toContain("Inner body");
    expect(m.to).not.toContain("other");
    expect(m.attachments.map((x) => x.name)).toEqual(["Message 1.eml"]);
    expect((await parseMessage(m.attachments[0]!.bytes)).body).toBe("Inner body");
  });
  it("bounds parsing and preview before extraction", async () => {
    for (const sample of [
      bytes("not a message"),
      new ArrayBuffer(16 * MiB + 1),
      multipart(Array(101).fill(part("a.txt", "abc"))),
      bytes("From: " + "x".repeat(100000) + "\r\n\r\nTest"),
    ]) {
      await expect(parseMessage(sample)).rejects.toThrow();
    }
    const long = await parseMessage(bytes("Subject: Long\r\n\r\n" + "ø".repeat(MiB + 100)));
    expect(long.truncated).toBe(true);
    expect(long.body.length).toBe(MiB);
  });
  it("publishes limits before upload and routes the message worker without forwarding credentials", async () => {
    const file = { kind: "other" as const, name: "example.EML", mediaType: "text/plain" };
    expect(format(file)).toMatchObject({ kind: "document", reader: "message" });
    expect(family(file)).toBe("message");
    expect(previewAdvisory({ name: file.name, type: file.mediaType, size: 16 * MiB + 1 }, {} as DriveUsageView)).toContain("16 MiB");
    const res = await filesCalculation(
      new Request("https://app.admetos.org/api/drive/calculation/message.worker-UCDR83.js", { headers: { cookie: "session" } }),
      {
        fetch: async (req) => {
          expect(req.headers.has("cookie")).toBe(false);
          expect(new URL(req.url).pathname).toBe("/assets/message.worker-UCDR83.js");
          return new Response("", { headers: { "content-type": "text/javascript" } });
        },
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("connect-src 'none'");
  });
});
