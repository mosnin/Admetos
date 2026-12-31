import assert from "node:assert/strict";

// Only the isolated, loopback e2e fixture accepts test identities.
export const origin = "http://127.0.0.1:8794";
const root = origin + "/api/drive";
export function as(person) {
  const request = async (path, value, expected, extra) => {
    const binary = value instanceof Uint8Array;
    const get = value === undefined;
    const r = await fetch(root + path, {
      method: get ? "GET" : "POST",
      redirect: "manual",
      body: binary ? value : JSON.stringify(value),
      headers: {
        "x-fixture-person": person,
        origin,
        ...(get ? {} : { "content-type": binary ? "application/octet-stream" : "application/json" }),
        ...extra,
      },
    });
    const label = path.replace(/uploads\/[^/]+/, "uploads/[handle]");
    if (expected) assert.equal(r.status, expected, person + " " + label + " status " + r.status);
    else assert.ok(r.ok, person + " " + label + " status " + r.status);
    return r;
  };
  return {
    request,
    get: async (path = "") => (await request(path)).json(),
    post: async (path, body = {}) => (await request(path, body)).json(),
    part: async (handle, n, bytes) => request("/uploads/" + handle + "/parts/" + n, bytes),
  };
}
export async function upload(name, data, opts = {}, owner = as("owner")) {
  const { handle, partBytes, parts } = await owner.post("/uploads", { name, bytes: data.length, ...opts });
  for (let n = 1; n <= parts; n++) await owner.part(handle, n, data.subarray((n - 1) * partBytes, n * partBytes));
  return owner.post("/uploads/" + handle + "/complete");
}

// Multiple browser runs against the same disposable worker can cross its
// included allowance. Require the real cost review in that case and ensure
// extraction has not started any upload before the user accepts the quote.
export async function extractFixture(page, prompt, bytes, items = 1) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(new URL(page.url()).origin, origin);
  assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
  const usage = await as("owner").get("/usage");
  const projected = usage.bytes + (usage.reservedBytes ?? 0) + bytes;
  const cost = projected > (usage.freeBytes ?? usage.quota);
  const requests = [];
  const observe = (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/drive/uploads") requests.push(r.method());
  };
  page.on("request", observe);
  try {
    await prompt.getByRole("button", { name: "Extract files", exact: true }).click();
    if (cost) {
      const quote = page.getByRole("dialog", { name: "Review storage cost", exact: true });
      await quote.getByText(/Additional storage costs \$0\.02 per GiB over 30 days/).waitFor();
      await quote.getByText("Studio · " + bytes + " B selected", { exact: true }).waitFor();
      assert.deepEqual(requests, []);
      const name = items === 1 ? "Continue" : "Continue with " + items;
      await quote.getByRole("button", { name, exact: true }).click();
      console.log("Included storage exceeded. Verified the local quote before allowing extraction.");
    }
  } finally {
    page.off("request", observe);
  }
}
