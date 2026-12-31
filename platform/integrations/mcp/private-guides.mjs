// Shared offline verifier. Only independently reviewed static files can
// enter the package. A digest binds the bytes and grants no authority.
import { checksum, guideRegistry, registry } from "./guide-registry.mjs";
import { target } from "./render.mjs";

const MAX_GUIDES = 12;
const MAX_FILE = 40 * 1024;
const MAX_SET = 512 * 1024;
const format = "admetos.client-guides/v1";
const fail = () => new Error("Check the selected address, independent fingerprints and private guide files.");
const ensure = value => { if (!value) throw fail(); };
const digest = value => typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
const name = app => "admetos-app-" + app;
const encoder = new TextEncoder();
const canonical = value => encoder.encode(JSON.stringify(value) + "\n");
const pin = async bytes => "sha256:" + await checksum(bytes);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const valid = app => typeof app === "string" && /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(app) &&
  !app.includes("--") && app !== "admetos" && !registry.products.includes(app);

async function readPinned(bytes, limit, expected) {
  ensure(bytes instanceof Uint8Array && bytes.byteLength && bytes.byteLength <= limit && digest(expected));
  const data = new Uint8Array(bytes);
  ensure(await pin(data) === expected);
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  const value = JSON.parse(raw);
  ensure(raw === JSON.stringify(value) + "\n");
  return value;
}

export { MAX_FILE, MAX_GUIDES, MAX_SET, canonical, digest, ensure, fail, format, pin, readPinned, selected, valid };

export async function readSingle(bytes, expected, app) {
  return verifyFile(await readPinned(bytes, MAX_FILE, expected), app);
}

async function verifyFile(raw, app) {
  ensure(valid(app) && raw?.record?.app === app && typeof raw.text === "string");
  const { registeredBinding, listingDigest, tools, pairs, probes, discoveryDigest, guide } = raw.record;
  ensure(digest(registeredBinding) && digest(listingDigest) && Number.isInteger(tools) && tools >= 1 && tools <= 500 &&
    digest(discoveryDigest) && Number.isInteger(pairs) && pairs >= tools && pairs <= 2 * tools &&
    Number.isInteger(probes) && probes >= 1 && probes <= 128);
  ensure(guide && typeof guide === "object" && !Array.isArray(guide));
  const { mode, size, digest: hash, reviewId } = guide;
  const record = {
    ok: true, version: 1, app, registeredBinding, listingDigest, tools, pairs, probes, discoveryDigest,
    callsChecked: false, approved: false, guide: { mode, size, digest: hash, reviewId },
  };
  ensure(equal(raw, { format: "admetos.client-guide/v1", record, text: raw.text }));
  const proof = guideRegistry({ format: "admetos.mcp-discovery", version: 1, products: [record] });
  const bytes = encoder.encode(raw.text);
  await proof.check(app, bytes);
  const header = /^---\nname: ([^\n]+)\ndescription: ([A-Z][A-Za-z0-9, .'()-]{1,510}\.)\n---\n\n# [^\n]+\n\n/.exec(raw.text);
  ensure(header?.[1] === name(app) && raw.text.endsWith("\n") && raw.text.split("\n## Release reference\n").length === 2 &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(raw.text.replaceAll("\n", "")));
  return { record, text: raw.text };
}

function selected(options) {
  ensure(options.profile === undefined || options.profile === "standard");
  const { url, workspace, issuer, surface } = target(options);
  return { url, workspace, issuer, surface };
}

/** Verify only as local plugin files. No new resource URI, discovery
 * route, live publisher, executable plugin code or product grant. */
export async function verifyGuideSet(options, { bytes, expected }) {
  try {
    const address = selected(options);
    const raw = await readPinned(bytes, MAX_SET, expected);
    ensure(Array.isArray(raw?.files) && raw.files.length > 0 && raw.files.length <= MAX_GUIDES);
    const files = [];
    let previous = "";
    for (const item of raw.files) {
      const app = item.record.app;
      ensure(valid(app) && app > previous);
      previous = app;
      files.push(await verifyFile({ format: "admetos.client-guide/v1", ...item }, app));
    }
    ensure(equal(raw, { format, address, files }));
    return { expected, address, files };
  } catch { throw fail(); }
}


/** Apply only to a fresh local build. Keep remote resources unchanged. */
export async function addLocalGuides(files, options, input) {
  if (input === undefined) return files;
  const targetAddress = selected(options);
  const { expected, files: guides } = await verifyGuideSet(options, input);
  const inventory = JSON.parse(files.get("inventory.json"));
  ensure(inventory.profile === undefined);
  ensure(equal(targetAddress, {
    url: inventory.url, workspace: inventory.workspace, issuer: inventory.issuer, surface: inventory.surface,
  }));
  const plugins = ["portable", "chatgpt", "claude", "cursor", "grok-cli", "grok-build", "gemini"];
  const local = guides.map(({ record }) => ({
    app: record.app, file: "skills/" + name(record.app) + "/SKILL.md",
    size: record.guide.size, digest: record.guide.digest, reviewId: record.guide.reviewId,
  }));
  const original = new Set(files.keys());
  for (const [i, entry] of local.entries()) {
    inventory.skills.push(name(entry.app));
    for (const dir of [...plugins, "http"]) {
      const path = dir + "/" + entry.file;
      ensure(!files.has(path));
      files.set(path, guides[i].text);
    }
  }
  for (const dir of [...plugins, ""]) {
    const path = dir ? dir + "/README.md" : "README.md";
    ensure(files.has(path));
    files.set(path, files.get(path) + "\n## Private product skills\n\n" +
      "Keep these local guides inside the reviewed workspace. Verify the current tools and permissions before use. " +
      "A local guide grants no access. It can differ from the resources offered on the gateway.\n\n" +
      "This build includes " + local.map(d => name(d.app)).join(", ") + ".\n\nGuide set `" + expected + "`.\n");
  }
  files.set("http/private-guides.json", JSON.stringify({
    format: "admetos.local-skills/v1", server: inventory.url, issuer: inventory.issuer, expected, skills: local,
  }, null, 2) + "\n");
  inventory.privateGuides = expected;
  inventory.files = [...inventory.files, ...[...files.keys()].filter(path => !original.has(path))].sort();
  files.set("inventory.json", JSON.stringify(inventory, null, 2) + "\n");
  files.delete("SHA256SUMS");
  const sums = await Promise.all([...files.keys()].sort().map(async path => (await checksum(files.get(path))) + "  " + path));
  files.set("SHA256SUMS", sums.join("\n") + "\n");
  return files;
}
