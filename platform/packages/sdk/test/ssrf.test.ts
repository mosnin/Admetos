import { describe, expect, it } from "vitest";
import { EndpointRefused, checkResolvedEndpoint, dohResolver, guardedFetch, type PinnedFetch } from "../src/ssrf.js";

it("checks every resolver answer, shares the decision with delivery and keeps malformed values out of errors", async () => {
  const { calls, connect } = recorder();
  const url = new URL("https://app.example.com/h");
  const publicIp = "8.8.8.8";
  for (const set of [
    [publicIp, ""], Array<string>(1), ["private-dns-message"], [publicIp, "not an address"],
    Array<string>(513).fill(publicIp), null as unknown as string[],
  ]) {
    const resolve = async () => set;
    const checked = await checkResolvedEndpoint(url, resolve);
    expect(checked.ok).toBe(false);
    expect(JSON.stringify(checked)).not.toContain("private-dns-message");
    await expect(guardedFetch(resolve, connect)(url.href)).rejects.toBeInstanceOf(EndpointRefused);
  }
  expect(calls).toHaveLength(0);
});

it("refuses truncated negatives and records of the wrong address family", async () => {
  for (const record of [
    { Status: 3, TC: true },
    { Status: 0, Answer: [{ type: 1, data: "2001:4860:4860::8888" }] },
    { Status: 0, Answer: [{ type: 28, data: "8.8.8.8" }] },
  ]) {
    const resolve = dohResolver(async () => Response.json(record));
    await expect(resolve("app.example.com")).rejects.toThrow(/DNS/);
  }
});

/** A resolver whose answers can change between calls, as a rebinding name's do. */
function dns(initial: Record<string, string[]>) {
  const table = { ...initial };
  return { table, resolve: async (host: string) => table[host] ?? [] };
}

function recorder(answer: () => Response = () => new Response("ok")) {
  const calls: { url: string; address: string; redirect: RequestRedirect | undefined }[] = [];
  const connect: PinnedFetch = async (url, init, address) => {
    calls.push({ url: url.toString(), address, redirect: init.redirect });
    return answer();
  };
  return { calls, connect };
}

describe("guardedFetch", () => {
  it("connects to the address it checked, and checks again on every call", async () => {
    const net = dns({ "app.example.com": ["93.184.216.34"] });
    const { calls, connect } = recorder();
    const get = guardedFetch(net.resolve, connect);
    expect((await get("https://app.example.com/mcp", { method: "POST" })).status).toBe(200);
    expect(calls).toEqual([{ url: "https://app.example.com/mcp", address: "93.184.216.34", redirect: "manual" }]);

    // The name rebinds to the metadata address after it was checked once: the next call is refused.
    net.table["app.example.com"] = ["169.254.169.254"];
    await expect(get("https://app.example.com/mcp")).rejects.toBeInstanceOf(EndpointRefused);
    // So is a name with one private address among public ones.
    net.table["app.example.com"] = ["93.184.216.34", "10.0.0.7"];
    await expect(get("https://app.example.com/mcp")).rejects.toThrow(/non-public address 10\.0\.0\.7/);
    expect(calls).toHaveLength(1);
  });

  it("refuses private literals, names that do not resolve, and anything but https", async () => {
    const { calls, connect } = recorder();
    const get = guardedFetch(async () => [], connect);
    for (const url of ["https://127.0.0.1/", "https://[::1]/", "https://[fd00:ec2::254]/", "https://10.1.2.3/", "http://app.example.com/", "https://localhost/", "https://app.example.com/"]) {
      await expect(get(url), url).rejects.toBeInstanceOf(EndpointRefused);
    }
    expect(calls).toHaveLength(0);
  });

  it("rejects opaque browser replies and network errors even when a connector returns a Response", async () => {
    const net = dns({ "app.example.com": ["93.184.216.34"] });
    for (const type of ["opaque", "opaqueredirect", "error"]) {
      const { connect } = recorder(() => Object.defineProperty(new Response(), "type", { value: type }));
      await expect(guardedFetch(net.resolve, connect)("https://app.example.com/")).rejects.toBeInstanceOf(EndpointRefused);
    }
  });

  it("never follows a redirect, wherever it points", async () => {
    const net = dns({ "app.example.com": ["93.184.216.34"] });
    const { calls, connect } = recorder(() => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }));
    const get = guardedFetch(net.resolve, connect);
    await expect(get("https://app.example.com/mcp")).rejects.toThrow(/redirected \(302\); not followed/);
    expect(calls.map((c) => c.url)).toEqual(["https://app.example.com/mcp"]);
  });
});
