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
