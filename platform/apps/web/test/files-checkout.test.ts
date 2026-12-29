import { expect, it, vi, describe } from "vitest";
import { saveDesktopFile, localChanges } from "../src/pages/files/checkout-disk";
function fake(initial = "", name = "Budget.xlsx") {
  let file = new File([initial], name, { lastModified: 1 });
  const replace = (text: string) => (file = new File([text], name, { lastModified: 1 }));
  const writes: Uint8Array<ArrayBuffer>[] = [];
  const abort = vi.fn(async () => {});
  const close = vi.fn(async () => {
    file = new File(writes, name, { lastModified: 1 });
  });
  const onWrite = vi.fn();
  const handle = {
    name,
    getFile: async () => file,
    createWritable: async () => ({
      abort,
      close,
      write: async (value: Uint8Array<ArrayBuffer>) => {
        writes.push(value);
        onWrite();
      },
    }),
  } as unknown as FileSystemFileHandle;
  const controller = new AbortController();
  const stream = (data: string) => async () => new Blob([data]).stream();
  const start = (data: string, length = data.length) =>
    saveDesktopFile(handle, "Budget.xlsx", length, stream(data), controller.signal, () => {});
  return { handle, replace, abort, close, start, controller, onWrite, read: () => file.text() };
}
describe("One local file for the current check-out", () => {
  it("detects equal-length changes even with exactly the same modified time", async () => {
    const { start, replace, controller } = fake();
    const target = await start("initial");
    const read = () => localChanges(target, controller.signal);
    expect(await read()).toBe(null);
    replace("revised");
    expect(await (await read())!.text()).toBe("revised");
    replace("initial");
    expect(await read()).toBe(null);
    replace("");
    await expect(read()).rejects.toThrow(/empty/);
  });
  it("refuses to replace a document or change its extension", async () => {
    const source = fake("existing");
    await expect(source.start("next")).rejects.toThrow(/overwrite/);
    expect(await source.read()).toBe("existing");
    await expect(fake("", "Budget.exe").start("next")).rejects.toThrow(/extension/);
    const during = fake();
    during.onWrite.mockImplementation(() => during.replace("changed"));
    await expect(during.start("next")).rejects.toThrow(/overwrite/);
    expect(during.abort).toHaveBeenCalled();
    expect(await during.read()).toBe("changed");
  });
  it("aborts on a cancelled, truncated or overlong download", async () => {
    for (const length of [3, 4, 5]) {
      const { controller, onWrite, start, close, abort, read } = fake();
      if (length === 4) onWrite.mockImplementation(() => controller.abort());
      await expect(start("four", length)).rejects.toThrow();
      expect(abort).toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(await read()).toBe("");
    }
  });
});
