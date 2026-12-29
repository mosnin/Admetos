import { it, expect, describe } from "vitest";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { unstable_readConfig as parse } from "wrangler";
import { locationReview, verifyLocation, withLocation, checkLocation } from "../scripts/files-location.mjs";

const accountId = "a".repeat(32);
const db = "12345678-1111-4111-b111-123456789abc";
const created = "2026-12-01T00:00:00.000Z";
const review = {
  stage: "production",
  accountId,
  bucket: "admetos-drive",
  databaseId: db,
  bucketCreated: created,
  jurisdiction: "eu",
  validThrough: "2027-12-01",
  coverage: "files-core-storage",
  contractRef: "fixture",
  reviewed: true,
};
function validate(change = {}, preview = false) {
  const prefix = preview ? "FILES_PREVIEW_" : "FILES_";
  return locationReview({
    stage: preview ? "preview" : "production",
    preview,
    store: preview ? "admetos-drive-preview" : "admetos-drive",
    env: { CLOUDFLARE_ACCOUNT_ID: accountId, [prefix + "STORAGE_JURISDICTION"]: "eu", [prefix + "LOCATION_REVIEW"]: "fixture" },
    load: () => JSON.stringify({ ...review, ...change }),
    now: new Date("2026-12-10T00:00:00Z"),
  });
}

describe("Location preflight", () => {
  it("requires a review of the exact environment within its approved dates", () => {
    for (const bad of [
      { validThrough: "2026-12-09" },
      { validThrough: "2027-02-30" },
      { reviewed: false },
      { contractRef: "" },
      { accountId: "b".repeat(32) },
      { stage: "preview" },
      { jurisdiction: "weur" },
      { coverage: "everything" },
    ])
      expect(() => validate(bad)).toThrow();
    expect(() => validate({}, true)).toThrow();
    expect(validate()).not.toHaveProperty("contractRef");
  });
  it("uses a jurisdiction-scoped bucket lookup and checks the D1 API, never a region hint", () => {
    const name = review.bucket;
    const trace = [];
    const check = (database = {}, bucket = {}, filesId = db) =>
      verifyLocation({
        review: validate(),
        store: name,
        filesId,
        inventory: [{ name, uuid: db }],
        wrangler: (args) => {
          trace.push(args.join(" "));
          return JSON.stringify(args[0] === "r2" ? { name, created, ...bucket } : { uuid: db, name, jurisdiction: "eu", ...database });
        },
      });
    check();
    expect(trace).toEqual(["d1 info " + db + " --json", "r2 bucket info admetos-drive --jurisdiction eu --json"]);
    expect(() => check({ jurisdiction: undefined, location: "weur" })).toThrow();
    expect(() => check({ jurisdiction: "us" })).toThrow();
    expect(() => check({ uuid: "other" })).toThrow();
    expect(() => check({}, { created: "2026-12-02" })).toThrow();
    expect(() => check({}, { name: "admetos-drive-preview" })).toThrow();
    expect(() => check({}, {}, "other")).toThrow();
  });
  it.each([true, false])("parses real Wrangler templates without changing the other environment, preview=%s", (preview) => {
    const dir = mkdtempSync(join(tmpdir(), "files-location-"));
    try {
      const store = preview ? "admetos-drive-preview" : "admetos-drive";
      const approved = validate({ bucket: store, stage: preview ? "preview" : "production" }, preview);
      const template = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
      const config = join(dir, "wrangler.toml");
      writeFileSync(config, withLocation(template, store, preview, approved));
      for (const test of [true, false]) {
        const conf = parse({ config, env: test ? "preview" : undefined }, { hideWarnings: true });
        const db = conf.d1_databases[0],
          bucket = conf.r2_buckets[0];
        checkLocation(conf, db, bucket, test === preview ? approved : undefined);
        expect(() => checkLocation(conf, db, { ...bucket, jurisdiction: "weur" }, approved)).toThrow();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
