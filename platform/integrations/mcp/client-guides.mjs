#!/usr/bin/env node
// Operator tooling, no network or package loader. A guide remains trusted
// editorial text. A digest can bind reviewed material, never approve it.
import { constants } from "node:fs";
import { lstat, open, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  MAX_FILE, MAX_GUIDES, MAX_SET, addLocalGuides, canonical, digest, ensure, fail,
  format, pin, readSingle, selected, valid, verifyGuideSet,
} from "./private-guides.mjs";

// Only a fixed, explicit file. Refuse changed length, reparse through a
// closed shape and compare all bytes, including key order and final LF.
async function load(file, limit, expected) {
  ensure(typeof file === "string" && file && digest(expected));
  const path = resolve(file);
  const info = await lstat(path);
  ensure(info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= limit && await realpath(path) === path);
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await fd.stat();
    ensure(stat.isFile() && stat.nlink === 1 && stat.dev === info.dev && stat.ino === info.ino && stat.size === info.size);
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    ensure(offset === info.size);
    return bytes.subarray(0, offset);
  } finally {
    await fd.close();
  }
}

export async function collect(options) {
  try {
    const { guide, source, base, issuer, surface } = options;
    ensure(base && issuer && surface && source && Array.isArray(guide) && guide.length && guide.length <= MAX_GUIDES);
    const address = selected(options);
    const approved = new Map();
    for (const value of guide) {
      const [app, expected, ...extra] = value.split("=");
      ensure(!extra.length && valid(app) && digest(expected) && !approved.has(app));
      approved.set(app, expected);
    }
    const files = [];
    for (const app of [...approved.keys()].sort()) {
      const expected = approved.get(app);
      const bytes = await load(join(source, app + ".guide.json"), MAX_FILE, expected);
      files.push(await readSingle(bytes, expected, app));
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
  const usage = "node client-guides.mjs --workspace slug --base url --issuer url --surface core|all --source directory --guide app=sha256:... [--guide ...] --out new-file";
  try {
    const string = { type: "string" };
    const { values, tokens } = parseArgs({ strict: true, tokens: true, options: {
      workspace: string, base: string, issuer: string, surface: string, source: string,
      guide: { type: "string", multiple: true }, out: string, help: { type: "boolean" },
    } });
    if (values.help) console.log(usage);
    else {
      const single = tokens.filter(t => t.kind === "option" && t.name !== "guide").map(t => t.name);
      ensure(values.out && single.length === 6 && new Set(single).size === single.length);
      const { bytes, expected, apps } = await collect(values);
      await writeFile(values.out, bytes, { flag: "wx", mode: 0o600 });
      console.log(JSON.stringify({ format, apps, expected, approved: false }));
    }
  } catch {
    console.error("Cannot assemble private guides. Check the trusted source, fingerprints and options.\n" + usage);
    process.exitCode = 1;
  }
}
