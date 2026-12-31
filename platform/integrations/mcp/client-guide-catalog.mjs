#!/usr/bin/env node
// Operator-only input. Never copy this deployment inventory into a client.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { MAX_GUIDES, canonical, digest, ensure, fail, pin, readPinned, selected, valid } from "./private-guides.mjs";
import { guidePins, load, savePrivate, sourceGuide } from "./guide-input.mjs";

const LIMIT = 64;
const MAX_BYTES = 64 * 1024;
const format = "admetos.client-guide-catalog/v1";
const targets = "admetos.mcp-guide-targets/v1";
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const read = async (path, expected) => readPinned(await load(path, MAX_BYTES, expected), MAX_BYTES, expected);

function productsOf(source, includeGuides) {
  const { proposalId, candidateDigest, products } = source;
  ensure(digest(proposalId) && digest(candidateDigest) && Array.isArray(products) && products.length && products.length <= LIMIT);
  let prior = "", total = 0;
  const ids = new Set();
  return products.map(row => {
    const { app, releaseId, registeredBinding, listingDigest, tools, fileDigest, reviewId } = row;
    ensure(valid(app) && app > prior && digest(releaseId) && !ids.has(releaseId));
    ensure(digest(registeredBinding) && digest(listingDigest) && Number.isSafeInteger(tools) && tools >= 1);
    total += tools;
    ensure(total <= LIMIT);
    prior = app;
    ids.add(releaseId);
    const product = { app, releaseId, registeredBinding, listingDigest, tools };
    if (!includeGuides) return product;
    ensure(digest(fileDigest) && digest(reviewId));
    return { ...product, fileDigest, reviewId };
  });
}

async function match(source, target, fileDigest) {
  const result = await sourceGuide(source, target.app, fileDigest);
  const { registeredBinding, listingDigest, tools, pairs } = result.record;
  ensure(registeredBinding === target.registeredBinding && listingDigest === target.listingDigest);
  ensure(tools === target.tools && pairs === tools);
  return result;
}

function catalog(address, targetsDigest, { proposalId, candidateDigest }, products) {
  ensure(digest(targetsDigest));
  return { format, address, targetsDigest, proposalId, candidateDigest, products, approved: false };
}

/** Link all operator-pinned guide files to the checked deployment. Evidence
 * of an installation, current account, scope or authority is out of scope. */
export async function catalogGuides(options) {
  try {
    const { source, guide, targets: path, "expect-targets": expected } = options;
    ensure(options.base && options.issuer && options.surface && source);
    const address = selected(options);
    const approved = guidePins(guide, LIMIT);
    const raw = await read(path, expected);
    const products = productsOf(raw, false);
    ensure(same(raw, { format: targets, proposalId: raw.proposalId, candidateDigest: raw.candidateDigest,
      products, runtimeChecked: false, approved: false, applied: false }));
    ensure(approved.size === products.length && products.every(p => approved.has(p.app)));
    const entries = [];
    for (const product of products) {
      const fileDigest = approved.get(product.app);
      const { record } = await match(source, product, fileDigest);
      entries.push({ ...product, fileDigest, reviewId: record.guide.reviewId });
    }
    const bytes = Buffer.from(canonical(catalog(address, expected, raw, entries)));
    ensure(bytes.byteLength <= MAX_BYTES);
    return { bytes, expected: await pin(bytes), apps: entries.length };
  } catch { throw fail(); }
}

/** Read only the requested files. A client receives the exact same selected
 * guide set as a direct build, with no adjacent product names or pins. */
export async function selectCatalog(options, address) {
  const { source, select, catalog: path, "expect-catalog": expected } = options;
  ensure(options.guide === undefined && Array.isArray(select) && select.length > 0 && select.length <= MAX_GUIDES);
  const requested = new Set(select);
  ensure(requested.size === select.length && [...requested].every(valid));
  const raw = await read(path, expected);
  const products = productsOf(raw, true);
  ensure(same(raw, catalog(address, raw.targetsDigest, raw, products)));
  const rows = products.filter(p => requested.has(p.app));
  ensure(rows.length === requested.size);
  const files = [];
  for (const row of rows) {
    const file = await match(source, row, row.fileDigest);
    ensure(file.record.guide.reviewId === row.reviewId);
    files.push(file);
  }
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const usage = "node client-guide-catalog.mjs --workspace slug --base url --issuer url --surface core|all " +
    "--source directory --targets file --expect-targets sha256:... --guide app=sha256:... [--guide ...] --out new-file";
  try {
    const string = { type: "string" };
    const { values, tokens } = parseArgs({ strict: true, tokens: true, options: {
      workspace: string, base: string, issuer: string, surface: string, source: string, targets: string,
      "expect-targets": string, guide: { type: "string", multiple: true }, out: string, help: { type: "boolean" },
    } });
    if (values.help) console.log(usage);
    else {
      const single = tokens.filter(t => t.kind === "option" && t.name !== "guide").map(t => t.name);
      ensure(values.out && single.length === 8 && new Set(single).size === single.length);
      const { bytes, apps, expected } = await catalogGuides(values);
      await savePrivate(values.out, bytes);
      console.log(JSON.stringify({ format, apps, expected, approved: false }));
    }
  } catch {
    console.error("Cannot prepare the private guide catalog. Verify the target and all guide pins.\n" + usage);
    process.exitCode = 1;
  }
}
