import { afterEach, describe, expect, it, vi } from "vitest";
import { TransferRate, timeRemaining } from "../src/lib/transfer-rate";
import { uploadFile } from "../src/lib/upload";
import { TransferQueue } from "../src/components/file-transfers";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { ClientError } from "../src/client/port";

const MiB = 1024 ** 2;
const make = (name: string) => ({ path: [] as string[], file: new File(["abc"], name) });
const target = { space: "private" as const, folder: null };
const actor = { person: "usr_1", workspace: "org_1" };
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("upload telemetry", () => {
  it("counts only new bytes and resets on a retry or stall", () => {
    const rate = new TransferRate();
    expect(rate.update(74 * MiB, 0).rate).toBe(0);
    expect(rate.update(75 * MiB, 200).rate).toBe(0);
    expect(rate.update(78 * MiB, 2000).rate).toBe(2 * MiB);
    expect(rate.update(78 * MiB, 7000).at).toBe(2000);
    expect(rate.update(77 * MiB, 8000).rate).toBe(0);
    expect(rate.update(83 * MiB, 9000).rate).toBe(6 * MiB);
    expect(rate.update(84 * MiB, 26000).rate).toBe(0);
    for (let i = 1; i <= 25; i++) rate.update((84 + i) * MiB, 26000 + i * 1000);
    expect(rate.update(110 * MiB, 52000).rate).toBe(MiB);
    expect(timeRemaining(13 * MiB, MiB)).toBe("About 15 s left");
    expect(timeRemaining(62 * MiB, MiB)).toBe("About 2 min left");
    expect(timeRemaining(121 * MiB, 16384)).toBe("About 2.2 h left");
    expect(timeRemaining(2, 0)).toBe("");
    expect(timeRemaining(0, 100)).toBe("");
  });

  it("separates concurrent in-flight parts, failed attempts, late callbacks and confirmations", async () => {
    const client = fakeClient("new");
    const file = new File([new Uint8Array(9 * MiB)], "Footage.webm");
    let attempt = 0;
    const calls: number[][] = [],
      landed: number[] = [];
    let late: ((n: number) => void) | undefined;
    const send = client.driveSendPart;
    vi.spyOn(client, "driveSendPart").mockImplementation(async (h, n, b, progress) => {
      if (n === 1 && !attempt++) {
        late = progress;
        progress?.(4 * MiB);
        throw new ClientError("offline");
      }
      progress?.(b.size * 2);
      late?.(7 * MiB);
      return send(h, n, b);
    });
    await uploadFile(client, file, target, {
      onSending: (a, b) => calls.push([a, b]),
      onProgress: (a) => landed.push(a),
      sleep: async () => {},
    });
    expect(calls[0]).toEqual([0, 0]);
    expect(calls).toContainEqual([0, 4 * MiB]);
    expect(calls).toContainEqual([0, 5 * MiB]);
    expect(calls).toContainEqual([0, MiB]);
    expect(calls.every(([a, b]) => a! + b! <= file.size)).toBe(true);
    expect(calls.at(-1)).toEqual([file.size, 0]);
    expect(landed).toHaveLength(3);
    expect(landed.at(-1)).toBe(file.size);
  });

  it("uses the signed-in browser's context for the same-origin part and invalidates a changed login", async () => {
    const events = new EventTarget(),
      notice = vi.fn();
    events.addEventListener("admetos:files-context", notice);
    vi.stubGlobal("window", events);
    const fetcher = vi.fn(async () => Response.json({ filesContext: "expected-context" }));
    vi.stubGlobal("fetch", fetcher);
    const headers = new Headers(),
      open = vi.fn(),
      progress = vi.fn();
    class Part {
      upload = { onprogress: (_: unknown) => {} };
      open = open;
      status = 409;
      responseText = "{}";
      onload = () => {};
      getResponseHeader = (key: string) => (key === "x-files-context" ? "changed" : null);
      setRequestHeader = (key: string, value: string) => headers.set(key, value);
      send(bytes: Blob) {
        this.upload.onprogress({ loaded: bytes.size });
        this.onload();
      }
    }
    vi.stubGlobal("XMLHttpRequest", Part);
    const client = httpClient();
    await client.viewer();
    await expect(client.driveSendPart("abc", 1, new Blob(["hello"]), progress)).rejects.toMatchObject({ code: "conflict" });
    expect(headers.get("x-files-context")).toBe("expected-context");
    expect(headers.get("content-type")).toBe("application/octet-stream");
    expect(open).toHaveBeenCalledWith("POST", "/api/drive/uploads/abc/parts/1");
    expect(notice).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenCalledWith(5);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("batch controls", () => {
  it("cancels only jobs covered by the review and never removes completed entries", async () => {
    const client = fakeClient("new"),
      q = new TransferQueue(client, actor);
    const first = q.add([make("Complete.txt")], target);
    await vi.waitFor(() => expect(q.snapshot().rows[0]?.state).toBe("done"));
    q.connection(false);
    const old = q.add([make("First"), make("Second")], target);
    q.pauseAll();
    expect(
      q
        .snapshot()
        .rows.slice(1)
        .map((r) => r.state),
    ).toEqual(["paused", "paused"]);
    q.add([make("Later")], target);
    q.cancelAll([...first, ...old]);
    expect(q.snapshot().rows.map((r) => r.name)).toEqual(["Complete.txt", "Later"]);
    q.pauseAll();
    q.connection(true);
    expect(q.snapshot().rows[1]?.state).toBe("paused");
    q.resumeAll();
    await vi.waitFor(() => expect(q.snapshot().rows[1]?.state).toBe("done"));
    q.dispose();
  });
  it("only retries failures that have a valid path to recovery", async () => {
    const client = fakeClient("new"),
      q = new TransferQueue(client, actor);
    vi.spyOn(client, "driveStartUpload").mockRejectedValueOnce(new ClientError("full")).mockRejectedValueOnce(new ClientError("blocked"));
    q.add([make("Full"), make("Blocked")], target);
    await vi.waitFor(() => expect(q.snapshot().rows.map((r) => r.state)).toEqual(["failed", "failed"]));
    q.retryAll();
    await vi.waitFor(() => expect(q.snapshot().rows.map((r) => r.state)).toEqual(["done", "failed"]));
    expect(client.driveStartUpload).toHaveBeenCalledTimes(3);
    q.dispose();
  });
});
