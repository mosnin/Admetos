import { describe, expect, it, vi } from "vitest";
import { filesCalculation } from "../worker/files-calculation";

const origin = "https://app.admetos.org";
const script = "text.worker-afY5_2-7.js";
function serve(path: string, method = "GET", type = "text/javascript") {
  const fetch = vi.fn(async (request: Request) => {
    expect(request.url).toBe(origin + "/assets/" + script);
    expect([...request.headers]).toEqual([]);
    return new Response("/* reader */", { headers: { "content-type": type, "set-cookie": "bad=1" } });
  });
  const response = filesCalculation(
    new Request(origin + path, {
      method,
      headers: { cookie: "session=example", referer: origin + "/r/hidden", authorization: "Bearer test" },
    }),
    { fetch },
  );
  return { fetch, response };
}

describe("Files reader assets", () => {
  it.each(["/files-readers/", "/api/drive/calculation/"])("isolates public reader code at %s", async (path) => {
    const { response, fetch } = serve(path + script);
    const delivered = await response;
    expect(delivered.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(delivered.headers.get("set-cookie")).toBeNull();
    expect(delivered.headers.get("referrer-policy")).toBe("no-referrer");
    expect(delivered.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    for (const directive of ["default-src", "connect-src", "script-src"]) {
      expect(delivered.headers.get("content-security-policy")).toContain(directive + " 'none'");
    }
    expect(await delivered.text()).toBe("/* reader */");
  });
  it("rejects arbitrary modules, queries, writes and a SPA fallback", async () => {
    const path = "/files-readers/" + script;
    for (const { response, fetch } of [
      serve("/files-readers/other.worker-afY5_2-7.js"),
      serve(path + "?v=1"),
      serve(path + ".css"),
      serve(path, "POST"),
      serve("/files-readers/sub/" + script),
    ]) {
      expect((await response).status).toBe(404);
      expect(fetch).not.toHaveBeenCalled();
    }
    expect((await serve(path, "GET", "text/html").response).status).toBe(404);
  });
});
