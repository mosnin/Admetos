#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { Slug, isReservedAppId } from "@admetos/contracts";
import { runProject } from "./project.js";

process.exitCode = await runProject(process.argv.slice(2), async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  return {
    version: pkg.version,
    zod: pkg.dependencies.zod,
    validId: id => Slug.safeParse(id).success && !isReservedAppId(id, false),
    read: path => readFile(new URL("../templates/" + path, import.meta.url), "utf8"),
  };
});
