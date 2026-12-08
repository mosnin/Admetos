#!/usr/bin/env node
import { runCli } from "./run.js";

/** `admetos-conformance [file | origin | manifest url]`: the manifest half, for CI. */
process.exitCode = await runCli(process.argv.slice(2), { out: console.log, err: console.error });
