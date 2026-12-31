#!/usr/bin/env node
// Operator tooling, no network or package loader. A guide remains trusted
// editorial text. A digest can bind reviewed material, never approve it.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  MAX_GUIDES, MAX_SET, addLocalGuides, canonical, ensure, fail, format, pin, selected, verifyGuideSet,
} from "./private-guides.mjs";
import { guidePins, load, savePrivate, sourceGuide } from "./guide-input.mjs";
import { selectCatalog } from "./client-guide-catalog.mjs";

export async function collect(options) {
  try {
    const { guide, source, base, issuer, surface } = options;
    ensure(base && issuer && surface && source);
    const address = selected(options);
    let files;
    if (options.catalog !== undefined || options["expect-catalog"] !== undefined || options.select !== undefined) {
      files = await selectCatalog(options, address);
    } else {
      const approved = guidePins(guide, MAX_GUIDES);
      files = [];
      for (const app of [...approved.keys()].sort()) files.push(await sourceGuide(source, app, approved.get(app)));
    }
    const bytes = Buffer.from(canonical({ format, address, files }));
    ensure(bytes.byteLength <= MAX_SET);
    return { bytes, expected: await pin(bytes), apps: files.length };
  } catch { throw fail(); }
}

async function inputFor({ guides, "expect-guides": expected }) {
  if (guides === undefined && expected === undefined) return;
  try {
    return { bytes: await load(guides, MAX_SET, expected), expected };
  } catch { throw fail(); }
}

export async function readClientGuides(options) {
  const copy = { ...options };
  const input = await inputFor(copy);
  if (input) return verifyGuideSet(copy, input);
}

export async function includePrivateGuides(files, options) {
  const copy = { ...options };
  return addLocalGuides(files, copy, await inputFor(copy));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const usage = "node client-guides.mjs --workspace slug --base url --issuer url --surface core|all --source directory " +
    "(--guide app=sha256:... [--guide ...] | --catalog file --expect-catalog sha256:... --select app [--select ...]) --out new-file";
  try {
    const string = { type: "string" };
    const { values, tokens } = parseArgs({ strict: true, tokens: true, options: {
      workspace: string, base: string, issuer: string, surface: string, source: string,
      catalog: string, "expect-catalog": string, select: { type: "string", multiple: true },
      guide: { type: "string", multiple: true }, out: string, help: { type: "boolean" },
    } });
    if (values.help) console.log(usage);
    else {
      const single = tokens.filter(t => t.kind === "option" && t.name !== "guide" && t.name !== "select").map(t => t.name);
      ensure(values.out && single.length === (values.catalog ? 8 : 6) && new Set(single).size === single.length);
      const { bytes, expected, apps } = await collect(values);
      await savePrivate(values.out, bytes);
      console.log(JSON.stringify({ format, apps, expected, approved: false }));
    }
  } catch {
    console.error("Cannot assemble private guides. Check the trusted source, fingerprints and options.\n" + usage);
    process.exitCode = 1;
  }
}
