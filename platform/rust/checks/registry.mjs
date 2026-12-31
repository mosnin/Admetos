// Check the compiled Rust data input against the local platform build.
// The installed-kit comparison in desk.mjs exercises the packaged copy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RESERVED_APP_IDS } from "../../packages/contracts/dist/index.js";

const file = new URL("../sdk/src/status/reserved-apps.v1.json", import.meta.url);
const native = JSON.parse(readFileSync(file, "utf8"));
assert.deepEqual(native, RESERVED_APP_IDS);
assert.equal(new Set(native).size, native.length);
console.log(native.length, "reserved application IDs agree with the built contracts.");
