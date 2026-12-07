#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { checkManifest } from "@admetos/sdk";

/** `admetos-conformance <path/to/admetos.app.json>`: the manifest half, for CI. */
const path = process.argv[2] ?? "admetos.app.json";
const result = checkManifest(JSON.parse(readFileSync(path, "utf8")));
if (result.ok) {
  console.log(`ok  ${result.manifest.id}: manifest valid`);
} else {
  for (const p of result.problems) console.error(`err ${p}`);
  process.exitCode = 1;
}
