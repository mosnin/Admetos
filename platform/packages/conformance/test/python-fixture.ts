import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";

// Test-only ordered JSON pipe. Limit each exchange, drop the child
// after a framing failure and never log a body, token or traceback.
export function pythonFixture<T>(python: string, host: string) {
  if (!isAbsolute(python) || !isAbsolute(host)) throw Error("Supply the absolute test interpreter");
  const child = spawn(python, ["-I", "-B", host, "--requests"], { env: {}, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let failed = false;
  const stop = () => { failed = true; child.kill(); };
  child.stdin.on("error", stop);
  child.on("error", stop);
  const closed = new Promise<number | null>(resolve => child.once("close", code => resolve(code)));
  let tail = Promise.resolve();
  return {
    request(data: object) {
      const work = tail.then(async () => {
        const body = JSON.stringify(data) + "\n";
        if (failed || Buffer.byteLength(body) > 4 * 1024 * 1024) throw Error("Invalid fixture input");
        const timeout = setTimeout(stop, 15_000);
        try {
          child.stdin.write(body);
          const line = await lines.next();
          if (line.done || failed || Buffer.byteLength(line.value) > 5 * 1024 * 1024) throw Error();
          return JSON.parse(line.value) as T;
        } catch {
          stop();
          throw Error("Python request fixture failed");
        } finally { clearTimeout(timeout); }
      });
      tail = work.then(() => {}, () => {});
      return work;
    },
    async close() {
      await tail;
      child.stdin.end();
      const timeout = setTimeout(stop, 5000);
      try {
        if (await closed !== 0 && !failed) throw Error("Python fixture did not close cleanly");
      } finally { clearTimeout(timeout); }
    },
  };
}
