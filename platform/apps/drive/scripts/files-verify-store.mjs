// Operator-only inventory, outside the Worker. No SQL, path, endpoint,
// workspace identifier or file name accepted from the command line.
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { verifyTarget } from "./files-health.mjs";
import { isCatalogQuery, original, ensure, InventoryError } from "./files-catalog.mjs";
import { compareObjects } from "./files-objects.mjs";

export function options(args) {
  const usage = "Choose --preview or --production. For original bytes, also pass --verify-bytes --max-gib=N.";
  const stage = args.filter((a) => ["--preview", "--production"].includes(a));
  ensure(stage.length === 1, usage);
  const extra = args.filter((a) => a !== stage[0]);
  const max = extra.find((a) => /^--max-gib=[1-9]\d{0,5}$/.test(a));
  ensure(args.length === 1 || (args.length === 3 && max && extra.includes("--verify-bytes")), usage);
  return { stage: stage[0].slice(2), ...(max ? { budget: Number(max.split("=")[1]) * 1024 ** 3 } : {}) };
}

function cloud({ env, stage, transport }) {
  const prefix = stage === "preview" ? "FILES_PREVIEW_" : "FILES_";
  const bucket = stage === "preview" ? "admetos-drive-preview" : "admetos-drive";
  const database = env[prefix + "D1_ID"],
    jur = env[prefix + "STORAGE_JURISDICTION"];
  const root = "https://api.cloudflare.com/client/v4/accounts/" + env.CLOUDFLARE_ACCOUNT_ID;
  const objects = "/r2/buckets/" + bucket + "/objects";
  const send = async (path, body, raw = false) => {
    let response;
    try {
      response = await transport(root + path, {
        method: body ? "POST" : "GET",
        redirect: "error",
        headers: {
          authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN,
          accept: raw ? "application/octet-stream" : "application/json",
          ...(raw ? { "accept-encoding": "identity" } : {}),
          ...(jur && !body ? { "cf-r2-jurisdiction": jur } : {}),
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(raw ? 1800000 : 60000),
      });
    } catch {
      throw new InventoryError("Cannot read the selected Cloudflare inventory.");
    }
    ensure(
      response.status === 200,
      response.status === 429
        ? "Cloudflare throttled this inventory. Wait and retry."
        : "Cannot confirm the inventory. Check object and D1 read access.",
    );
    if (raw) return response;
    const data = await response.json().catch(() => null);
    ensure(data?.success === true && Array.isArray(data.result) && (!data.errors || !data.errors.length), "Incomplete inventory response.");
    return data;
  };
  return {
    async query(sql, after) {
      ensure(isCatalogQuery(sql), "Unsupported catalog query.");
      const { result } = await send("/d1/database/" + database + "/query", { sql, params: [after] });
      ensure(result.length === 1 && result[0]?.success === true && !result[0]?.meta?.rows_written, "Cannot confirm D1 results.");
      return result[0].results;
    },
    async list(cursor) {
      const search = new URLSearchParams({ per_page: "500" });
      if (cursor) search.set("cursor", cursor);
      return send(objects + "?" + search);
    },
    async read(key) {
      ensure(original(key), "Unexpected object path.");
      return send(objects + "/" + key, undefined, true);
    },
  };
}

function paced() {
  let last;
  return async (url, init) => {
    if (last !== undefined) await pause(Math.max(0, 320 - (performance.now() - last)));
    last = performance.now();
    return fetch(url, init);
  };
}

export async function verifyStore({ stage, budget }, { env = process.env, transport = paced() } = {}) {
  ensure(env.NODE_TLS_REJECT_UNAUTHORIZED !== "0", "Enable TLS verification.");
  const target = { stage, env: { ...env }, transport };
  let health;
  try {
    health = await verifyTarget({ ...target, deep: true });
  } catch {
    throw new InventoryError(
      "Cannot confirm the Files environment. Check credentials and run files:health --" +
        (stage === "production" ? "production" : "preview") +
        " --reconcile.",
    );
  }
  // A policy conflict is a reason to inventory the bucket. Preserve
  // read-only evidence while reporting that the release is unsafe.
  ensure(health.issues.length === health.policyIssues.length, "Resolve files:health reconciliation differences before checking R2.");
  const result = await compareObjects(cloud(target), { budget });
  ensure(result.counts.activeOriginals === health.counts.unique_objects, "The catalog has changed since reconciliation.");
  return health.policyIssues.length ? { ...result, ok: false, policyIssues: health.policyIssues } : result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = options(process.argv.slice(2).filter((a) => a !== "--"));
    console.log(
      config.stage +
        " Files. Checking bindings, accounting and private objects." +
        (config.budget ? " Verifying immutable originals within the selected limit." : " Metadata only."),
    );
    const result = await verifyStore(config);
    console.log(JSON.stringify(result));
    if (!result.ok) throw new InventoryError("Review object discrepancies and bucket policies without changing the bucket.");
    console.log("Completed read-only inventory. Check pending multipart uploads, backup retention and the external ledger separately.");
  } catch (error) {
    console.error(error instanceof InventoryError ? error.message : "Could not verify Files storage. Response details withheld.");
    process.exitCode = 1;
  }
}
