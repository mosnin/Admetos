// The installed CLI and the kit use this same compiled file. Keep it Node-only,
// with the product metadata and template source supplied by the same release.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

export interface ProjectRelease {
  version: string;
  zod: string;
  validId(id: string): boolean;
  read(path: string): Promise<string>;
  /** Only the kit has a default source of portable packages. */
  kitPacks?: string;
}

export const templateFiles = (template: "read" | "notes") => {
  const reader = template === "read";
  const source = ["src/contract.ts", "src/server.ts", "src/smoke.ts", "manifest.mjs", "README.md"];
  if (!reader) source.push(
    "src/owner.ts", "src/client.ts", "src/agent.ts", "src/graph.ts", "src/worker.ts", "src/web.ts",
    "src/local-web.ts", "src/local.ts", "src/checks.ts", "dev.mjs", "owners.mjs", "ranges.mjs", "agent-demo.mjs",
    "graph-demo.mjs", "worker-demo.mjs", "web-demo.mjs", "src/mailbox.ts", "inbox-demo.mjs", "webhook-demo.mjs",
  );
  return source.map(file => template + "/" + file);
};

const errors = {
  arguments: "Check the command and options with --help.",
  invalid_id: "Choose a non-reserved app id of 2–40 lowercase letters, digits and hyphens, starting with a letter and ending in a letter or digit.",
  invalid_template: "Choose either --template notes or --template read.",
  invalid_origin: "Use an HTTPS origin without credentials, path, query or fragment.",
  exists: "Choose a new directory. Existing files were left alone.",
  parent: "Choose an existing parent directory with permission to create the project.",
  unavailable: "Check the templates and local packages for this release.",
  integrity: "Local packages differ from their lock. Use a complete, trusted kit.",
  changed: "The plan differs from the expected digest. Review a new dry run.",
  incomplete: "Writing stopped after creating the directory. Inspect its contents before trying a new directory.",
};
type Failure = keyof typeof errors;
class ProjectError extends Error {
  constructor(readonly code: Failure) { super(errors[code]); }
}

function fail(code: Failure): never { throw new ProjectError(code); }

function usage(kit: boolean) {
  return (kit ? "node create.mjs" : "admetos-create") +
    " <new-directory> [--template notes|read] [--id <app-id>] [--origin <https-origin>]" +
    (kit ? "" : " [--packs <directory> [--portable]]") +
    " [--dry-run] [--expect <digest>] [--json]\n\n" +
    "Create a private TypeScript app with a typed client, server, local test and manifest.\n" +
    "Use --template read for one job lookup. The default notes app includes edits, events, web sessions and agent demos.\n" +
    "The id defaults to the directory name. The origin defaults to https://<app-id>.example.com.\n" +
    (kit ? "Carry the six local packages and lock with the new app. It can install offline after a move.\n"
      : "Use --packs to reference local packages. Add --portable with a complete kit to carry the locked dependencies.\n") +
    "Use --dry-run to inspect a file plan without writing. Use --expect with its sha256 digest to require that plan.\n" +
    "Use --json for a machine-readable result. The command never installs, registers or overwrites a project.";
}

const sha256 = (body: string | Buffer) => createHash("sha256").update(body).digest("hex");
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
type Files = Map<string, string | Buffer>;

type Package = {
  name: string; version: string; dependencies: Record<string, string>;
  devDependencies: Record<string, string>; engines: { node: string };
};
type LockItem = { resolved: string; integrity: string; version: string };
type Lock = { name: string; version: string; lockfileVersion: number; packages: Record<string, LockItem | Package> };

/** Rebind only the root and the six known local references. Verify every carried archive against npm's lock. */
async function carry(files: Files, pkg: Package, packs: string, source: Map<string, string>) {
  const raw = await readFile(join(packs, "vendor", "project-lock.json"), "utf8");
  let lock: Lock;
  try { lock = JSON.parse(raw); } catch { return fail("integrity"); }
  const { name, version, dependencies, devDependencies, engines } = pkg;
  const specs = { ...dependencies, ...devDependencies };
  if (lock?.lockfileVersion !== 3 || !lock.packages || !Object.hasOwn(lock.packages, "") ||
      Object.keys(lock.packages).length !== 7 || source.size !== 6) fail("integrity");
  for (const [key, ref] of Object.entries(specs)) {
    const entry = lock.packages["node_modules/" + key];
    const path = source.get(ref);
    if (!entry || typeof entry !== "object" || !("resolved" in entry) || !path || entry.resolved !== "file:../packs/" +
        relative(packs, path).split(sep).join("/") || (await stat(path)).size > 32 * 1024 * 1024) fail("integrity");
    const bytes = await readFile(path);
    const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    if (entry.integrity !== integrity || (key.startsWith("@admetos/") && !ref.endsWith("-" + entry.version + ".tgz"))) {
      fail("integrity");
    }
    entry.resolved = ref;
    files.set(ref.slice("file:".length), bytes);
  }
  lock.name = name;
  lock.version = version;
  lock.packages[""] = { name, version, dependencies, devDependencies, engines };
  files.set("package-lock.json", json(lock));
  files.set("vendor/NOTICE.md", await readFile(join(packs, "vendor", "NOTICE.md")));
}

function parse(args: string[]) {
  try {
    const parsed = parseArgs({
      args, allowPositionals: true, tokens: true,
      options: {
        help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
        template: { type: "string" }, id: { type: "string" }, origin: { type: "string" }, packs: { type: "string" },
        portable: { type: "boolean" }, json: { type: "boolean" }, "dry-run": { type: "boolean" }, expect: { type: "string" },
      },
    });
    const flags = parsed.tokens.filter(t => t.kind === "option").map(t => t.name);
    if (new Set(flags).size !== flags.length) fail("arguments");
    return parsed;
  } catch { return fail("arguments"); }
}

async function prepare(release: ProjectRelease, root: string, options: ReturnType<typeof parse>["values"]) {
  const { version } = release;
  const template = options.template ?? "notes";
  if (template !== "notes" && template !== "read") fail("invalid_template");
  const reader = template === "read";
  const id = options.id ?? basename(root);
  if (!release.validId(id)) fail("invalid_id");
  const origin = options.origin ?? "https://" + id + ".example.com";
  // A path that URL normalization would discard is still a path.
  if (!/^https:\/\/[^@/?#\\\s]+\/?$/i.test(origin)) fail("invalid_origin");
  const url = (() => {
    try { return new URL(origin); }
    catch { return fail("invalid_origin"); }
  })();
  if (url.protocol !== "https:" || url.href !== url.origin + "/") fail("invalid_origin");
  const name = id.split("-").filter(Boolean).map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(" ");
  if ((release.kitPacks && (options.packs !== undefined || options.portable)) ||
      (options.portable && !options.packs) || options.packs === "") fail("arguments");
  const portable = Boolean(release.kitPacks || options.portable);
  const packs = release.kitPacks ?? (options.packs && resolve(options.packs));
  const archives = new Map<string, string>();
  const tarball = async (path: string) => {
    if (!(await stat(path)).isFile()) fail("unavailable");
    const ref = portable ? "file:vendor/" + basename(path) : "file:" + relative(root, path).split(sep).join("/");
    archives.set(ref, path);
    return ref;
  };
  const spec = (part: string) => !packs ? version : tarball(join(packs, "admetos-" + part + "-" + version + ".tgz"));
  const vendor = packs && join(packs, "vendor");
  const offline = vendor && (await stat(vendor).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }))?.isDirectory() ? vendor : undefined;
  if (portable && !offline) fail("unavailable");
  const pkg = {
    name: id, private: true, type: "module", version: "0.0.0", engines: { node: ">=22" },
    scripts: {
      build: "tsc -p . && node manifest.mjs",
      ...(!reader && {
        dev: "npm run build && node dev.mjs",
        "test:owners": "npm run build && node owners.mjs",
        "test:ranges": "npm run build && node ranges.mjs",
        "demo:agent": "npm run build && node agent-demo.mjs",
        "demo:graph": "npm run build && node graph-demo.mjs",
        "demo:worker": "npm run build && node worker-demo.mjs",
        "demo:webhook": "npm run build && node webhook-demo.mjs",
        "demo:inbox": "npm run build && node inbox-demo.mjs",
        "demo:web": "npm run build && node web-demo.mjs",
      }),
      test: "npm run build && node dist/smoke.js && admetos-conformance dist/admetos-app.json",
    },
    dependencies: {
      "@admetos/contracts": await spec("contracts"), "@admetos/sdk": await spec("sdk"),
      ...(offline ? { jose: await tarball(join(offline, "jose.tgz")), zod: await tarball(join(offline, "zod.tgz")) } : { zod: release.zod }),
    },
    devDependencies: {
      "@admetos/conformance": await spec("conformance"),
      typescript: offline ? await tarball(join(offline, "typescript.tgz")) : "5.9.3",
    },
  };
  const files = new Map<string, string | Buffer>([
    ["package.json", json(pkg)],
    [".gitignore", "node_modules/\ndist/\n.admetos/\n.env\n.env.*\n.dev.vars*\n"],
  ]);
  const slug = reader ? "jobdesk" : "fieldnotes";
  const title = reader ? "Job Desk" : "Field Notes";
  files.set("tsconfig.json", await release.read("notes/tsconfig.json"));
  for (const entry of templateFiles(template)) {
    const file = entry.slice(template.length + 1);
    const text = await release.read(entry);
    files.set(file, text.replaceAll(`https://${slug}.example.com`, () => url.origin)
      .replaceAll(JSON.stringify(slug), () => JSON.stringify(id)).replaceAll(title, () => name));
  }
  if (portable && packs) await carry(files, pkg, packs, archives);
  const manifest = Array.from(files, ([path, bytes]) => ({
    path, bytes: Buffer.byteLength(bytes), sha256: sha256(bytes),
  })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const mode = portable ? "portable" : offline ? "offline" : packs ? "local" : "registry";
  const install = ["npm", portable ? "ci" : "install", ...(offline ? ["--offline"] : []), "--ignore-scripts", "--no-audit", "--no-fund"];
  const plan = {
    sdkVersion: version, appId: id, name, origin: url.origin, template, mode, files: manifest, next: [install, ["npm", "test"]],
    digest: "sha256:" + sha256(JSON.stringify(["admetos.project.v1", ...manifest.map(x => [x.path, x.sha256])])),
  };
  if (options.expect !== undefined && options.expect !== plan.digest) fail("changed");
  return { files, plan };
}

async function available(root: string) {
  try { await lstat(root); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") fail("parent");
    if (!await stat(dirname(root)).then(s => s.isDirectory()).catch(() => false)) fail("parent");
    return;
  }
  fail("exists");
}

async function create(root: string, files: Files) {
  // The plan is advisory. The only claim is an exclusive mkdir, even for an empty existing directory.
  try { await mkdir(root); }
  catch (error) { fail((error as NodeJS.ErrnoException).code === "EEXIST" ? "exists" : "parent"); }
  try {
    const dirs = new Set(Array.from(files.keys(), dirname));
    for (const dir of dirs) if (dir !== ".") await mkdir(join(root, dir));
    for (const [path, body] of files) await writeFile(join(root, path), body, { flag: "wx" });
  } catch {
    // Do not erase unknown files on an I/O error.
    fail("incomplete");
  }
}

export async function runProject(args: string[], load: () => Promise<ProjectRelease>): Promise<number> {
  const structured = args.slice(0, args.includes("--") ? args.indexOf("--") : args.length).includes("--json");
  const emit = (data: object) => console.log(JSON.stringify({ projectVersion: 1, ...data }));
  try {
    const { positionals, values } = parse(args);
    const release = await load();
    const help = usage(Boolean(release.kitPacks));
    if (values.help || values.version) {
      if (structured) emit({ kind: "info", sdkVersion: release.version, ...(values.help && { usage: help }) });
      else console.log(values.version ? release.version : help);
      return 0;
    }
    if (positionals.length !== 1 || !positionals[0]) fail("arguments");
    const root = resolve(positionals[0]);
    const { files, plan } = await prepare(release, root, values);
    await available(root);
    const dry = values["dry-run"];
    if (!dry) await create(root, files);
    if (structured) emit({ kind: dry ? "planned" : "created", ...plan });
    else if (dry) {
      console.log("Plan for", plan.name, "at", plan.origin, "using", plan.mode, "packages");
      for (const file of plan.files) console.log(" ", file.path, "(" + file.bytes + " bytes)");
      console.log("No files written. To require this plan, replace --dry-run with --expect", plan.digest);
    } else console.log("Created " + plan.name + ". In the new directory, run " + plan.next.map(cmd => cmd.join(" ")).join(" and then ") + ".");
    return 0;
  } catch (error) {
    const code = error instanceof ProjectError ? error.code : "unavailable";
    if (structured) emit({ kind: "error", code, message: errors[code] });
    else console.error(errors[code]);
    return 1;
  }
}
