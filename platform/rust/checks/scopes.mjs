// Execute the installed contract registry with synthetic input only.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  ACCOUNTS_SCOPES, AGENTS_SCOPES, EVENTS_SCOPES, MCP_SCOPES, PERSON_SCOPES, SCOPES, Scope
} from "@admetos/contracts";

const pkg = JSON.parse(readFileSync("./node_modules/@admetos/contracts/package.json"));
const names = Object.keys(SCOPES);
assert.deepEqual(Scope.options, names);
assert.deepEqual(MCP_SCOPES, names.filter(name => !PERSON_SCOPES.includes(name)));
for (const group of [names, PERSON_SCOPES, MCP_SCOPES, EVENTS_SCOPES, AGENTS_SCOPES, ACCOUNTS_SCOPES]) {
  assert.equal(new Set(group).size, group.length);
  assert(group.every(s => typeof s === "string" && names.includes(s)));
}
console.log(JSON.stringify({
  version:pkg.version, names, personal:PERSON_SCOPES, mcp:MCP_SCOPES,
  events:EVENTS_SCOPES, accounts:ACCOUNTS_SCOPES, agents:AGENTS_SCOPES
}));
