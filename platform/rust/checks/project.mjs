import { notes } from "./dist/contract.js";
import { nativeContract } from "./bridge/export.mjs";
import { checkManifest } from "@admetos/sdk";
import assert from "node:assert/strict";
const checked = checkManifest(notes.manifest);
assert.equal(checked.ok, true);
assert.deepEqual(checked.manifest, notes.manifest);
const { bytes, digest } = nativeContract(notes);
assert.deepEqual(bytes, nativeContract(notes).bytes);
assert.throws(() => nativeContract({ ...notes, catalog: [] }));
assert.throws(() => nativeContract({ ...notes, catalog: [...notes.catalog].reverse() }));
for (const changed of [{ agents: 1 }, { acceptsIfMatch: "true" }, { keyArgument: 1 }]) {
  assert.throws(() => nativeContract({ ...notes, tools: { ...notes.tools, save: { ...notes.tools.save, ...changed } } }));
}
console.error("Field Notes", digest, bytes.length);
process.stdout.write(bytes);
