// Read-only Cloudflare preflight and optional local Wrangler configuration.
// Takes only non-secret resource identifiers. Never creates, migrates or
// deploys resources. Run through the Files package's files:config script.
import {checkLocation,coverage,locationReview,verifyLocation,withLocation} from "./files-location.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_readConfig as readConfig } from "wrangler";

const drive = dirname(dirname(fileURLToPath(import.meta.url)));
const apps = dirname(drive);
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const publicClient = /^[a-zA-Z0-9][a-zA-Z0-9.:_-]{2,189}$/;
const args = new Set(process.argv.slice(2).filter((s) => s !== "--"));
const preview = args.has("--preview");
const stage = preview ? "preview" : "production";
const store = preview ? "admetos-drive-preview" : "admetos-drive";
const filename = "wrangler.files." + stage + ".local.toml";
const target = (app) => join(apps, app, filename);
const source = (app) => join(apps, app, "wrangler.toml");
const read = (app, env, prepared = false) => readConfig({ config: prepared ? target(app) : source(app), env }, { hideWarnings: true });
function check(condition, message) {
  if (!condition) throw new Error(message);
}
const one = (items, binding) => items.filter((i) => i.binding === binding);
function resources(conf, name) {
  const authority = one(conf.services, "FILES_ACCOUNTS");
  check(authority.length===1 && authority[0].service===name.replace("admetos-drive","admetos-accounts") && authority[0].entrypoint==="FilesAuthority","Verify the Files authority in Accounts");
  const db = one(conf.d1_databases, "DB");
  const bucket = one(conf.r2_buckets, "FILES");
  check(conf.name === name && db.length === 1 && db[0].database_name === name, "Unexpected D1 target for " + name);
  check(bucket.length === 1 && bucket[0].bucket_name === name, "Unexpected private R2 binding for " + name);
  check(!conf.vars?.DRIVE_ALLOW_MEMORY, "Memory storage is for local development only");
  check(conf.triggers.crons?.length > 0, "The storage sweep needs a cron trigger");
  return db[0];
}
function checkService(conf) {
  if(conf.name==="admetos-web"){
    const identity=one(conf.services,"FILES_IDENTITY");
    check(identity.length===1 && identity[0].service==="admetos-accounts" && identity[0].entrypoint==="FilesIdentity","Web needs the Accounts FilesIdentity binding");
  }
  const services = one(conf.services, "DRIVE");
  check(
    services.length === 1 && services[0].service === "admetos-drive" && services[0].entrypoint === "DriveStore",
    conf.name + " must use the production DriveStore binding",
  );
}

function wrangler(command) {
  try {
    return execFileSync("wrangler", command, {
      cwd: drive,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60000,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
  } catch {
    throw new Error("Cannot read " + command.slice(0, 2).join(" ") + ". Check Wrangler sign-in, the selected account and read access.");
  }
}
function resolveId(name, variable, current, inventory) {
  const configured = current === "REPLACE_WITH_D1_ID" ? undefined : current;
  const selected = process.env[variable] || configured;
  if (selected) check(idPattern.test(selected), variable + " needs a D1 UUID");
  if (!inventory) return selected;
  const matches = inventory.filter((d) => d.name === name);
  check(matches.length === 1 && idPattern.test(matches[0]?.uuid), "Expected exactly one D1 database named " + name);
  const actual = matches[0].uuid;
  check(!selected || selected.toLowerCase() === actual.toLowerCase(), "The supplied ID does not match " + name);
  return actual;
}
function substituteDatabase(text, name, value) {
  // Change the named binding only. In particular preview and production
  // never acquire one another's database id.
  const token = 'database_name = "' + name + '"';
  const start = text.indexOf(token);
  check(start !== -1 && start === text.lastIndexOf(token), "Expected one binding for " + name);
  const prefix = text.slice(0, start + token.length);
  const rest = text.slice(prefix.length);
  const match = /^([,\s]*database_id\s*=\s*)"[^"]+"/.exec(rest);
  check(match, "Unexpected Wrangler database format for " + name);
  return prefix + match[1] + JSON.stringify(value) + rest.slice(match[0].length);
}
function privateServices() {
  const prefix = preview ? "FILES_PREVIEW_" : "FILES_";
  const bindings = [];
  for (const name of ["SCANNER", "OCR", "RENDERER", "SPEECH", "VISION", "VISITOR_MAIL"]) {
    const key = prefix + name + "_SERVICE";
    const service = process.env[key];
    if (!service) continue;
    check(/^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(service), key + " must be a private Worker service name");
    check(!["admetos-drive", "admetos-drive-preview"].includes(service), "Do not bind the Files Worker to itself");
    const otherKey = (preview ? "FILES_" : "FILES_PREVIEW_") + name + "_SERVICE";
    check(process.env[otherKey] !== service, "Preview and production must use separate " + name + " workers");
    bindings.push({ binding: "FILES_" + name, service });
  }
  const mail = one(bindings, "FILES_VISITOR_MAIL")[0];
  if (mail) check(!bindings.some((b) => b !== mail && b.service === mail.service), "Mail needs a dedicated private service");
  return bindings;
}
function inspectionLimit(bindings) {
  const key = preview ? "FILES_PREVIEW_SCAN_LIMIT_MIB" : "FILES_SCAN_LIMIT_MIB";
  const limit = Number(process.env[key] || "512");
  const scanner = one(bindings, "FILES_SCANNER")[0];
  if (!scanner) {
    check(!process.env[key], key + " needs a scanner binding");
    return;
  }
  check(!bindings.some((b) => b.service === scanner.service && b !== scanner), "Inspection and document conversion require separate services");
  check(Number.isInteger(limit) && limit >= 1 && limit <= 5120, key + " must be between 1 and 5120");
  check(!/^admetos-files-scanner(-v2)?(-preview)?$/.test(scanner.service) || limit <= 512, "The bundled scanner can accept up to 512 MiB");
  return String(limit);
}
function preservationScope() {
  const key = preview ? "FILES_PREVIEW_PRESERVATION_ORGS" : "FILES_PRESERVATION_ORGS";
  const raw = process.env[key];
  if (!raw) return;
  const ids = raw.split(",");
  check(ids.length <= 100 && new Set(ids).size===ids.length && ids.every(id=>/^org_[a-zA-Z0-9_-]{2,80}$/.test(id)), key+" must contain up to 100 unique organization IDs separated by commas");
  const other=process.env[preview?"FILES_PRESERVATION_ORGS":"FILES_PREVIEW_PRESERVATION_ORGS"]?.split(",");
  check(!ids.some(id=>other?.includes(id)),"Use separate preview and production organizations for preservation");
  return raw;
}
function withInspection(template, bindings) {
  const limit = inspectionLimit(bindings);
  if (limit)
    template = preview
      ? template.replace("vars = { ISSUER", 'vars = { FILES_SCAN_LIMIT_MIB = "' + limit + '", ISSUER')
      : template.replace("[vars]", '[vars]\nFILES_SCAN_LIMIT_MIB = "' + limit + '"');
  const scope=preservationScope();
  if(scope)template=preview?template.replace("vars = { ","vars = { FILES_PRESERVATION_ORGS = "+JSON.stringify(scope)+", "):template.replace("[vars]","[vars]\nFILES_PRESERVATION_ORGS = "+JSON.stringify(scope));
  for (const { binding, service } of bindings) {
    template +=
      "\n[[" +
      (preview ? "env.preview." : "") +
      "services]]\nbinding = " +
      JSON.stringify(binding) +
      "\nservice = " +
      JSON.stringify(service) +
      "\n";
  }
  return template;
}
function writeFiles(entries,review) {
  for (const [app, content] of entries) {
    const file = target(app);
    if (existsSync(file))
      check(readFileSync(file, "utf8") === content, "Review existing apps/" + app + "/" + filename + " before replacing it.");
  }
  const made = [];
  try {
    for (const [app, content] of entries) {
      const file = target(app);
      if (!existsSync(file)) {
        writeFileSync(file, content, { mode: 0o600, flag: "wx" });
        made.push(file);
      }
    }
    const config = read("drive", preview ? "preview" : undefined, true);
    const db = resources(config, store);
    checkLocation(config,db,one(config.r2_buckets,"FILES")[0],review);
    check(config.vars.FILES_PRESERVATION_ORGS === preservationScope(), "Invalid preservation configuration");
    check(config.vars.FILES_SCAN_LIMIT_MIB === inspectionLimit(privateServices()), "Invalid inspection limit");
    for (const { binding, service } of privateServices()) {
      check(
        one(config.services, binding).length === 1 && one(config.services, binding)[0].service === service,
        "Invalid " + binding + " service",
      );
    }
    check(idPattern.test(db.database_id), "Failed to resolve the Files database");
    if (!preview) {
      const accounts = read("accounts", undefined, true);
      const web = read("web", undefined, true);
      checkService(accounts);
      checkService(web);
      if (process.env.FILES_DESKTOP === "off") check(web.vars.FILES_DESKTOP === "off","Failed to disable WebDAV in Web");
      check(idPattern.test(one(accounts.d1_databases, "DB")[0]?.database_id), "Failed to resolve the Accounts database");
      check(web.vars.CLIENT_ID !== "REPLACE_WITH_CLIENT_ID" && publicClient.test(web.vars.CLIENT_ID), "Failed to resolve the Web client");
    }
  } catch (error) {
    for (const file of made) unlinkSync(file);
    throw error;
  }
}
async function run() {
  for (const arg of args) check(["--preview", "--discover", "--write", "--require-ready", "--inventory"].includes(arg), "Unknown option " + arg);
  const prod = resources(read("drive"), "admetos-drive");
  const test = resources(read("drive", "preview"), "admetos-drive-preview");
  const accounts = read("accounts"),
    web = read("web");
  checkService(accounts);
  checkService(web);
  const auth = one(accounts.d1_databases, "DB");
  check(auth.length === 1 && auth[0].database_name === "admetos-accounts", "Unexpected Accounts database target");
  console.log("Validated separate Files R2/D1 bindings, scheduled cleanup and the Web and Accounts service bindings.");
  if(args.has("--inventory")){
    for(const [name,provider,info] of coverage)console.log(name+" ("+provider+")  "+info);
    console.log("Inventory covers potential data flows. Check the active environment and the applicable contracts before use.");
  }
  const review=locationReview({preview,store,stage,env:process.env});
  if(review)check(args.has("--discover"),"Run with --discover to confirm the reviewed jurisdiction. No resources will be changed.");
  else if(args.has("--inventory"))console.log("No specific storage jurisdiction has been verified by this preflight.");
  let inventory;
  if (args.has("--discover")) {
    check(process.env.CLOUDFLARE_ACCOUNT_ID, "Choose a Cloudflare account with CLOUDFLARE_ACCOUNT_ID before discovery.");
    const result = wrangler(["d1", "list", "--json"]);
    try {
      inventory = JSON.parse(result);
    } catch {
      throw new Error("Wrangler did not return a D1 inventory");
    }
    check(Array.isArray(inventory), "Expected a list of Cloudflare D1 databases");
    if(!review){
      wrangler(["r2", "bucket", "info", store]);
      console.log("Found the " + stage + " R2 bucket " + store + ".");
    }
  }
  const key = preview ? "FILES_PREVIEW_D1_ID" : "FILES_D1_ID";
  const filesId = resolveId(store, key, (preview ? test : prod).database_id, inventory);
  if(review){
    verifyLocation({review,store,filesId,inventory,wrangler});
    console.log("Verified the reviewed EU R2 and D1 storage resources. Separate review applies to processing, logs and backups.");
  }
  const other = preview ? process.env.FILES_D1_ID || prod.database_id : process.env.FILES_PREVIEW_D1_ID || test.database_id;
  const accountsId = preview ? undefined : resolveId("admetos-accounts", "ACCOUNTS_D1_ID", auth[0].database_id, inventory);
  const client = process.env.FILES_WEB_CLIENT_ID || (web.vars.CLIENT_ID === "REPLACE_WITH_CLIENT_ID" ? undefined : web.vars.CLIENT_ID);
  if (filesId) {
    const same = (value) => value && value.toLowerCase() === filesId.toLowerCase();
    check(
      !same(other) && !same(accountsId) && !same(process.env.ACCOUNTS_D1_ID || auth[0].database_id),
      "Files, preview and Accounts must use separate D1 databases",
    );
  }
  if (!preview && client)
    check(publicClient.test(client) && client !== "REPLACE_WITH_CLIENT_ID", "Provide the registered Web client id, never its secret");
  const missing = [];
  if(!preview&&process.env.FILES_DESKTOP)check(process.env.FILES_DESKTOP==="off","Set FILES_DESKTOP=off to block WebDAV or leave it unset.");
  if(preservationScope())console.log("Preservation scope configured. Verify fixed-term retention and closure terms for the selected organizations.");
  const bindings = privateServices();
  if (one(bindings, "FILES_VISITOR_MAIL").length) {
    check(!review, "Visitor mail is off in jurisdiction-specific storage environments");
    console.log("Verify the dedicated FILES_VISITOR_SECRET and delivery to a controlled mailbox before enabling guest codes.");
  }
  const limit = inspectionLimit(bindings);
  if (limit) console.log("Configured inspection capacity is " + limit + " MiB per file. Verify engine health and limits during staging.");
  if (!filesId) missing.push(key);
  if (!preview && !accountsId) missing.push("ACCOUNTS_D1_ID");
  if (!preview && !client) missing.push("FILES_WEB_CLIENT_ID");
  if (!preview && !one(bindings, "FILES_SCANNER").length) missing.push("FILES_SCANNER_SERVICE");
  if (missing.length) {
    const pending = "Pending " + stage + " identifiers — " + missing.join(", ") + ".";
    check(!args.has("--write") && !args.has("--require-ready"), pending);
    console.log(pending);
    return;
  }
  if (!args.has("--write")) {
    console.log("Local " + stage + " identifiers are available. No config files written.");
    return;
  }
  // Only the production Files release targets the same-origin dashboard.
  // Keep preview and the general portfolio's application templates independent.
  const template = (app) => {
    const config = readFileSync(source(app), "utf8");
    if (preview) return config;
    // The live Accounts worker already carries sender, operator and login settings.
    // Keep runtime bindings in place when shipping the dashboard with Files.
    const launch = 'keep_vars = true\n' + config.replace(/^ISSUER = "https:\/\/accounts\.admetos\.org"$/m, 'ISSUER = "https://admetos.si"');
    if (app === "accounts") {
      return launch
        .replace(/^(?:OPERATOR_USER_IDS|MAIL_FROM) = ""\n/gm, "")
        .replace("[vars]", '[vars]\nCOMPANY_HOME = "true"');
    }
    if (app === "web") return launch + '\n[build]\ncommand = "pnpm run build:dashboard"\n';
    return launch;
  };
  const entries = [["drive", withLocation(withInspection(substituteDatabase(template("drive"), store, filesId), bindings),store,preview,review)]];
  if (!preview) {
    entries.push(["accounts", substituteDatabase(template("accounts"), "admetos-accounts", accountsId)]);
    let content = template("web").replace(/^CLIENT_ID\s*=\s*"[^"]*"/m, "CLIENT_ID = " + JSON.stringify(client));
    if(process.env.FILES_DESKTOP==="off")content=content.replace("[vars]",'[vars]\nFILES_DESKTOP = "off"');
    entries.push(["web", content]);
  }
  writeFiles(entries,review);
  console.log("Prepared local " + filename + " in " + entries.map(([app]) => "apps/" + app).join(", ") + ". No remote changes.");
  if (preview) console.log("Pass --env preview with the preview config. The shared Web and Accounts templates are production only.");
}
run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
