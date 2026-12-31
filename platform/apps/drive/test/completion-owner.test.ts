import { describe, expect, it } from "vitest";
import { completeUpload, putPart, readContent, startUpload, sweep } from "../src/drive.js";
import { ADA, person, text, world } from "./harness.js";

const later = 6 * 60 * 1000;
const owner = person(ADA, "owner");

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

async function ready(resumable = false) {
  const w = world(),
    d = w.drive;
  const t = await startUpload(d, owner, {
    name: "paper.txt",
    bytes: 5,
    ...(resumable ? { resumable, startIntent: crypto.randomUUID() } : {}),
  });
  await putPart(d, t.uploadId, t.token, 1, text("paper"));
  const state = () => w.raw.prepare("SELECT status,scan_wait,scan_attempts FROM upload").get();
  const finish = () => completeUpload(d, t.uploadId, t.token, "reject");
  return { ...w, d, state, finish };
}

describe("Files upload completion ownership", () => {
  it.each(["clean", "blocked", "unavailable", "hold"] as const)(
    "fences a late %s verdict while recovery is inspecting the same bytes",
    async (verdict) => {
      const { d, clock, state, finish, audit, outbox, usageRow, blobs } = await ready(verdict === "hold");
      const started = gate(),
        resume = gate(),
        recovering = gate(),
        release = gate();
      let calls = 0;
      d.scanner = {
        managed: true,
        async scan() {
          if (++calls === 1) {
            started.open();
            await resume.wait;
            if (verdict === "unavailable" || verdict === "hold") throw new Error("inspector interrupted");
            return verdict;
          }
          recovering.open();
          await release.wait;
          return "clean";
        },
      };
      const old = finish();
      await started.wait;
      clock.t += later;
      const current = sweep(d);
      await recovering.wait;
      try {
        resume.open();
        await expect(old).rejects.toMatchObject({ code: "conflict" });
        expect(state()).toEqual({ status: "completing", scan_wait: 0, scan_attempts: 0 });
        expect(usageRow()).toMatchObject({ reserved_bytes: 5, used_bytes: 0 });
        expect(blobs.objects.size).toBe(1);
        expect(outbox()).toEqual([]);
        expect(audit().some((row) => ["upload.blocked", "upload.held", "file.created"].includes(row.action))).toBe(false);
      } finally {
        release.open();
        await current;
      }
      expect(calls).toBe(2);
      expect(state()).toEqual({ status: "completed", scan_wait: 0, scan_attempts: 0 });
      const file = await finish();
      expect(await new Response((await readContent(d, owner, file.id)).object.body).text()).toBe("paper");
      expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 5 });
      expect(outbox()).toHaveLength(1);
      expect(audit().filter((row) => row.action === "file.created")).toHaveLength(1);
    },
  );

  it("finishes bytes already accepted before expiry if inspection was never held", async () => {
    const { d, raw, clock, state, usageRow, outbox } = await ready();
    raw.prepare("UPDATE upload SET status='completing',completing_at=?,expires_at=?").run(clock.t, clock.t + 1);
    clock.t += later;
    await sweep(d);
    expect(state()).toMatchObject({ status: "completed" });
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 5 });
    expect(outbox()).toHaveLength(1);
  });

  it.each(["missing", "unacknowledged", "wrong length", "bad digest"] as const)(
    "recovery refuses inconsistent parts for %s",
    async (failure) => {
      const { d, raw, clock, state, usageRow, outbox, blobs } = await ready();
      raw.prepare("UPDATE upload SET status='completing',completing_at=?").run(clock.t);
      const edits = {
        missing: "DELETE FROM upload_part",
        unacknowledged: "UPDATE upload_part SET writing='pending'",
        "wrong length": "UPDATE upload_part SET bytes=2",
        "bad digest": "UPDATE upload_part SET sha256='bad'",
      };
      raw.prepare(edits[failure]).run();
      clock.t += later;
      await sweep(d);
      expect(state()).toMatchObject({ status: "aborted" });
      expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
      expect(blobs.objects.size).toBe(0);
      expect(outbox()).toEqual([]);
    },
  );
});
