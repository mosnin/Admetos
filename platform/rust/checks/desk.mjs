import { jobs } from "./contract.ts";
import { nativeContract } from "./bridge/export.mjs";
import { checkManifest } from "@admetos/sdk";
import { RESERVED_APP_IDS, canonicalJson } from "@admetos/contracts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
// Compare the exact bytes included by the Rust compiler, independent of
// the private Rust module layout or the formatting of its declarations.
const reservations = JSON.parse(readFileSync("/reserved.json", "utf8"));
assert.deepEqual(reservations, RESERVED_APP_IDS);
assert.equal(new Set(reservations).size, reservations.length);
const checked = checkManifest(jobs.manifest);
assert.equal(checked.ok, true);
assert.deepEqual(checked.manifest, jobs.manifest);
const { bytes, digest } = nativeContract(jobs);
console.error("Job Desk", process.version, digest, bytes.length);
if (!existsSync("/job-desk")) process.stdout.write(bytes);
else {
  const proposal = execFileSync("/job-desk", ["--contract"], {maxBuffer:512*1024});
  const native = JSON.parse(proposal);
  assert.deepEqual(native, JSON.parse(bytes));
  const canonical = canonicalJson(JSON.parse(bytes));
  assert.equal(proposal.toString(),canonical+"\n");
  const pin = createHash("sha256").update(canonical).digest("hex");
  assert.equal(pin,"1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a");
  const manifest = execFileSync("/job-desk", ["--manifest"], {maxBuffer:64*1024});
  assert.deepEqual(JSON.parse(manifest),jobs.manifest);
  const verified = checkManifest(native.manifest);
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.manifest, native.manifest);
  console.log("The Rust and TypeScript applications declare the same contract.");
}
