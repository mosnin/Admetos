import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import type { Admission, McpCommands } from "@admetos/sdk/mcp-commands";
import type { McpCommandEvidence } from "@admetos/contracts";
import { scaffoldMcpStore } from "../src/mcp-store.js";
import { verifyMcpCommandOrder } from "../src/mcp-command-order.js";
import { verifyMcpCommands } from "../src/mcp-commands.js";
import { verifyMcpReadRedemptions } from "../src/mcp-redemptions.js";

// Opt-in, on a dedicated test host. No cloud project, ambient credentials,
// downloaded executable or existing Convex data. A new local CLI identity
// exists only for the lifetime of this private development instance.
const engine = process.env.MCP_CONVEX_BIN;
const require = createRequire(import.meta.url);
const loopback = "127.0.0.1";

async function ports() {
  const a = createServer(), b = createServer();
  try {
    return await Promise.all([a, b].map(async s => {
      s.listen(0, loopback);
      await once(s, "listening");
      const address = s.address();
      if (!address || typeof address === "string") throw Error("Expected a local port");
      return String(address.port);
    }));
  } finally {
    a.close();
    b.close();
  }
}

it.skipIf(!engine)("runs the generated Convex adapter in a disposable interactive backend", async () => {
  if (!isAbsolute(engine!) || process.getuid?.() === 0) throw Error("Use a trusted absolute path as a test user");
  const root = await mkdtemp("/tmp/admetos-convex-");
  const env = {
    PATH: dirname(process.execPath) + ":/usr/bin:/bin", CI: "true", DO_NOT_TRACK: "1", HOME: root, TMPDIR: root,
    CONVEX_VERSION_API_ORIGIN: "http://127.0.0.1:1", CONVEX_PROVISION_HOST: "http://127.0.0.1:1",
  };
  const run = (command: string, args: string[], name: string, extra = {}) => {
    const result = spawnSync(command, args, {
      cwd: root, env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000,
    });
    // Never include command arguments, CLI output or fixture keys in failures.
    if (result.status !== 0) throw Error("Local Convex " + name + " failed");
    return result.stdout.trim();
  };
  try {
    const folder = join(root, "convex");
    await scaffoldMcpStore("convex", folder);
    await copyFile(new URL("./fixtures/convex-command-action.ts.txt", import.meta.url), join(folder, "commandFixture.ts"));
    await writeFile(join(root, "package.json"), JSON.stringify({
      name: "admetos-fixture", private: true, type: "module", dependencies: { convex: require("convex/package.json").version },
    }));
    await symlink(fileURLToPath(new URL("../node_modules/", import.meta.url)), join(root, "node_modules"), "dir");
    const instance = ["--instance-name", "admetos-command-test", "--instance-secret", randomBytes(32).toString("hex")];
    const admin = run(engine!, ["keygen", "admin-key", ...instance], "initialization");
    if (!admin) throw Error("Missing local test identity");
    const [port, site] = await ports();
    const url = "http://" + loopback + ":" + port;
    const server = spawn(engine!, ["--interface", loopback, "--port", port!, "--site-proxy-port", site!,
      "--convex-origin", url, "--convex-site", "http://" + loopback + ":" + site, "--disable-beacon",
      ...instance, "--local-storage", join(root, "files"), join(root, "database.sqlite3")],
      { cwd: root, env, stdio: "ignore" });
    let stopped = false;
    const done = once(server, "exit").catch(() => {}).then(() => { stopped = true; });
    try {
      const timeout = Date.now() + 20_000;
      while (!stopped && Date.now() < timeout) {
        const ready = await fetch(url + "/version", { redirect: "error", signal: AbortSignal.timeout(300) }).catch(() => null);
        if (ready?.ok) { await ready.body?.cancel(); break; }
        await delay(100);
      }
      if (stopped || Date.now() >= timeout) throw Error("Local Convex instance unavailable");
      run(process.execPath, [join(dirname(require.resolve("convex/package.json")), "bin/main.js"),
        "dev", "--once", "--typecheck", "disable"], "local build",
        { CONVEX_SELF_HOSTED_URL: url, CONVEX_SELF_HOSTED_ADMIN_KEY: admin });
      run(process.execPath, [require.resolve("typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck",
        "--target", "ES2022", "--lib", "ES2022,DOM", "--module", "ESNext", "--moduleResolution", "bundler",
        "convex/commandFixture.ts", "convex/mcpCommands.ts"], "generated type check");
      const ref = makeFunctionReference<"action">("commandFixture:exercise");
      const client = () => {
        const c = new ConvexHttpClient(url, { logger: false });
        // The SDK deliberately omits this administrative test method
        // from application types. Never pass it to the product bundle.
        (c as ConvexHttpClient & { setAdminAuth(key: string): void }).setAdminAuth(admin);
        return c;
      };
      const redeem = makeFunctionReference<"action">("commandFixture:ticket");
      const tickets = await verifyMcpReadRedemptions({ open: () => {
        const c = client();
        return { redeem: (ticket, expiresAt) => c.action(redeem, { ticket, expiresAt }) as Promise<boolean> };
      } });
      expect(tickets).toMatchObject({ ok: true, contenders: 32, unique: 34, repeats: 65 });
      const open = (): Required<McpCommands> => {
        const c = client();
        return {
          reserve: (operation, digest, orgId) =>
            c.action(ref, { step: "reserve", operation, digest, orgId }) as Promise<Admission>,
          complete: async (operation, digest, orgId) => {
            await c.action(ref, { step: "complete", operation, digest, orgId });
          },
          observe: (operation, orgId) =>
            c.action(ref, { step: "observe", operation, orgId }) as Promise<McpCommandEvidence>,
        };
      };
      const report = await verifyMcpCommands({ open });
      expect(report).toMatchObject({ ok: true, contenders: 8, observations: 11, completed: 1, unresolved: 2 });
      const order = await verifyMcpCommandOrder({ open });
      expect(order.ok).toBe(true);
      if (process.env.MCP_EVIDENCE === "1") console.log("MCP_CONVEX_BACKEND_ORDER " + JSON.stringify(order));
      if (process.env.MCP_EVIDENCE === "1") console.log("MCP_CONVEX_BACKEND " + JSON.stringify(report));
    } finally {
      if (!stopped) server.kill("SIGTERM");
      const deadline = setTimeout(() => server.kill("SIGKILL"), 10_000);
      try { await done; } finally { clearTimeout(deadline); }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 175_000);
