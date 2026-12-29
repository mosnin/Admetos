import { describe, expect, it, vi } from "vitest";
import { fakeClient } from "../src/client/fake";
import { ClientError } from "../src/client/port";
import { destinations, TransferQueue } from "../src/components/file-transfers";
import { checkSources, droppedFiles, sourceFiles } from "../src/lib/file-drop";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

const actor = { workspace: "org_1", person: "usr_1" };
const files = (...names: string[]) => sourceFiles(names.map((name) => new File(["hello"], name, { type: "text/plain" })));
const root = { folder: null, space: "private" as const };

describe("the shell's Files transfers", () => {
  it("leaves a sealed reservation to Storage instead of retrying, resending parts or discarding it on dismiss",async()=>{
    const client=fakeClient("new");
    const finish=vi.spyOn(client,"driveFinishUpload").mockRejectedValue(new ClientError("inspection_held"));
    const abort=vi.spyOn(client,"driveAbortUpload");
    const part=vi.spyOn(client,"driveSendPart");
    const queue=new TransferQueue(client,actor);
    const [id]=queue.add(files("Inspection.txt"),root);
    await vi.waitFor(()=>expect(queue.snapshot().rows[0]).toMatchObject({inspection:true,retry:false,state:"failed",sent:5}));
    expect(queue.hasUnfinished()).toBe(false);
    queue.retryAll();
    queue.retry(id!);
    queue.cancelAll();
    expect(queue.snapshot().rows).toHaveLength(1);
    queue.remove(id!);
    queue.dispose();
    expect(abort).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledOnce();
    expect(part).toHaveBeenCalledOnce();
  });
  it("makes one private folder per path in one batch and keeps the original actor", async () => {
    const c = fakeClient("new");
    const newFolder = vi.spyOn(c, "driveNewFolder");
    const resolve = destinations(c, { ...root, actor });
    const [a, b, cousin] = await Promise.all([resolve(["Team", "One"]), resolve(["Team", "One"]), resolve(["Team", "Two"])]);
    expect(newFolder).toHaveBeenCalledTimes(3);
    expect(newFolder).toHaveBeenCalledWith({ name: "Team", parent: null, space: "private", actor });
    expect(a).toEqual(b);
    expect(a.folder).not.toBe(cousin.folder);
    expect(a.actor).toEqual(actor);
    const again = await destinations(c, root)(["Team", "One"]);
    expect(again.folder).not.toBe(a.folder);
  });

  it("uses pathless Files for a flat drop and refuses to silently lose a folder in a mixed drop", async () => {
    const file=new File(["A"],"Proposal.txt");
    Object.defineProperty(file,"webkitRelativePath",{value:"Funding/Proposal.txt"});
    const broken=vi.fn(()=>{throw new Error("No OS path")});
    const data={items:[{kind:"file",webkitGetAsEntry:()=>({isFile:true,file:broken})}],files:[file]};
    await expect(droppedFiles(data as unknown as DataTransfer)).resolves.toEqual([{path:["Funding"],file}]);
    expect(broken).not.toHaveBeenCalled();
    await expect(droppedFiles({items:[{kind:"file",webkitGetAsEntry:()=>({isDirectory:true})},{kind:"file"}],files:[file]} as unknown as DataTransfer)).rejects.toThrow("could not be read");
  });

  it("keeps a reviewed destination for each level of a directory upload",async()=>{
    const c=fakeClient("new");
    const make=vi.spyOn(c,"driveNewFolder");
    const drop={root:null,proof:"a".repeat(64),nonce:crypto.randomUUID(),expires:Date.now()+50000};
    const dir=await destinations(c,{...root,drop,actor})(["Budget","FY2027"]);
    expect(dir).toMatchObject({drop,actor});
    expect(make.mock.calls.map(([input])=>input.drop)).toEqual([drop,drop]);
  });

  it("drains paged drops and creates empty folders without fake files or extra reservations", async () => {
    const directory = (name: string, pages: unknown[][] = []) => ({
      name,
      isDirectory: true,
      createReader: () => ({ readEntries: (read: (entries: unknown[]) => void) => read(pages.shift() ?? []) }),
    });
    const file = new File(["notes"], "Notes.txt");
    const top = directory("Trip", [[directory("Empty")], [{ isFile: true, file: (read: (f: File) => void) => read(file) }]]);
    const data = { items: [{ kind: "file", webkitGetAsEntry: () => top }] } as unknown as DataTransfer;
    const sources = await droppedFiles(data);
    expect(sources).toEqual([{ path: ["Trip", "Empty"] }, { path: ["Trip"], file }]);
    checkSources(sources);
    const c = fakeClient("new");
    const newFolder = vi.spyOn(c, "driveNewFolder");
    const start = vi.spyOn(c, "driveStartUpload");
    const queue = new TransferQueue(c, actor);
    queue.add(sources, root);
    await vi.waitFor(() => expect(queue.snapshot().rows.map((r) => r.state)).toEqual(["done", "done"]), { timeout: 5000 });
    expect(newFolder).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(1);
    expect(queue.snapshot().rows[0]).toMatchObject({ folder: true, name: "Empty", size: 0 });
    queue.dispose();
  });

  it("rejects unsafe names and folder depth before making any folders", () => {
    const f = files("Readme.txt")[0]!;
    expect(() => checkSources([{ ...f, path: ["a", ".."] }])).toThrow();
    expect(() => checkSources([{ ...f, path: Array(32).fill("deep") }])).toThrow();
    expect(() => checkSources(Array(2001).fill(f))).toThrow();
    expect(() => checkSources(files(".env", "recipes 你好.json", "assets.zip"))).not.toThrow();
  });

  it("pauses only after in-flight parts settle and resumes without starting or sending the same part again", async () => {
    const c = fakeClient("new");
    const start = vi.spyOn(c, "driveStartUpload");
    const held = gate();
    const landed = gate();
    const send = c.driveSendPart;
    const part = vi.spyOn(c, "driveSendPart").mockImplementation(async (h, n, b) => {
      await send(h, n, b);
      landed.resolve();
      await held.promise;
    });
    const queue = new TransferQueue(c, actor);
    queue.add(files("Expenses.csv"), root);
    await landed.promise;
    const key = queue.snapshot().rows[0]!.key;
    queue.pause(key);
    expect(queue.snapshot().rows[0]?.state).toBe("pausing");
    held.resolve();
    await vi.waitFor(() => expect(queue.snapshot().rows[0]?.state).toBe("paused"));
    expect(queue.snapshot().rows[0]?.sent).toBe(5);
    queue.retry(key);
    await vi.waitFor(() => expect(queue.snapshot().rows[0]?.state).toBe("done"));
    expect(part).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ ...root, actor }));
    expect(queue.hasUnfinished()).toBe(false);
    expect((await c.drive({ space: "private" })).items).toHaveLength(1);
    queue.clear();
    expect(queue.snapshot().rows).toEqual([]);
    queue.dispose();
  });

  it("bounds concurrency, clears paused transfers and releases reservations on a user change", async () => {
    const c = fakeClient("new");
    const held = gate();
    vi.spyOn(c, "driveSendPart").mockImplementation(() => held.promise);
    const abort = vi.spyOn(c, "driveAbortUpload");
    const queue = new TransferQueue(c, actor);
    queue.add(files("one.txt", "two.txt", "three.txt"), root);
    await vi.waitFor(() => expect(c.driveSendPart).toHaveBeenCalledTimes(2));
    expect(queue.snapshot().rows.map((r) => r.state)).toEqual(["sending", "sending", "queued"]);
    queue.pause(queue.snapshot().rows[2]!.key);
    queue.dispose();
    held.resolve();
    queue.add(files("stale.txt"), root);
    expect(abort).toHaveBeenCalledTimes(2);
    await vi.waitFor(async () => expect((await c.driveUsage()).reservedBytes).toBe(0));
    expect(queue.snapshot().rows).toEqual([]);
    expect(await c.drive({ space: "private" })).toMatchObject({ items: [] });
  });
});

describe("connection changes in the upload tray", () => {
  it("holds the queue offline, keeps user pauses through reconnect and forgets canceled files", async () => {
    const c = fakeClient("new");
    const start = vi.spyOn(c, "driveStartUpload");
    const queue = new TransferQueue(c, actor);
    queue.connection(false);
    queue.add(files("One", "Two", "Three", "Four"), root);
    const ids = queue.snapshot().rows.map((row) => row.key);
    expect(queue.snapshot().rows.every((row) => row.state === "waiting")).toBe(true);
    queue.pause(ids[1]!);
    queue.remove(ids[2]!);
    expect(start).not.toHaveBeenCalled();
    queue.connection(true);
    await vi.waitFor(() => expect(queue.snapshot().rows.map((r) => r.state)).toEqual(["done", "paused", "done"]));
    expect(start.mock.calls.map((c) => c[0].startIntent)).toEqual([ids[0], ids[3]]);
    queue.connection(false);
    queue.connection(true);
    expect(start).toHaveBeenCalledTimes(2);
    queue.dispose();
  });
  it("holds a late ticket through a network pause and finishes with it exactly once", async () => {
    const c = fakeClient("new");
    const started = gate(),
      wait = gate();
    const start = c.driveStartUpload;
    const expiry = "2026-12-24T12:00:00.000Z";
    const begin = vi.spyOn(c, "driveStartUpload").mockImplementation(async (input) => {
      const ticket = await start(input);
      started.resolve();
      await wait.promise;
      return { ...ticket, expiresAt: expiry };
    });
    const part = vi.spyOn(c, "driveSendPart");
    const abort = vi.spyOn(c, "driveAbortUpload");
    const queue = new TransferQueue(c, actor);
    queue.add(files("Late"), root);
    await started.promise;
    queue.connection(false);
    wait.resolve();
    await vi.waitFor(() => expect(queue.snapshot().rows[0]).toMatchObject({ state: "waiting", expiresAt: expiry }));
    expect(part).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
    queue.connection(true);
    await vi.waitFor(() => expect(queue.snapshot().rows[0]?.state).toBe("done"));
    expect(begin).toHaveBeenCalledTimes(1);
    expect(part).toHaveBeenCalledTimes(1);
    queue.dispose();
  });
  it("releases a late ticket when a paused job is removed before the reply", async () => {
    const c = fakeClient("new");
    const started = gate(),
      wait = gate();
    const start = c.driveStartUpload;
    vi.spyOn(c, "driveStartUpload").mockImplementation(async (input) => {
      const ticket = await start(input);
      started.resolve();
      await wait.promise;
      return ticket;
    });
    const abort = vi.spyOn(c, "driveAbortUpload");
    const queue = new TransferQueue(c, actor);
    queue.add(files("Cancel me"), root);
    await started.promise;
    queue.connection(false);
    queue.cancelAll();
    wait.resolve();
    await vi.waitFor(() => expect(abort).toHaveBeenCalledTimes(1));
    expect(queue.snapshot().rows).toEqual([]);
    queue.dispose();
  });
});
