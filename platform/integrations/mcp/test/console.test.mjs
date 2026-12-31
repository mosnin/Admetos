import { test } from "node:test";
import { decisionTopics } from "../console/decision-topics.mjs";
import { example as privateExample } from "./client-guide-fixture.mjs";
import { collect as collectPrivate } from "../client-guides.mjs";
import { registry } from "../guide-registry.mjs";
import { workflows } from "../workflows.mjs";
import release from "../discovery.lock.json" with { type: "json" };
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import JSZip from "jszip";
import { build, render, version } from "../build.mjs";
import { artifact, clients } from "../console/archive.mjs";
import { collectHealth, checkBudget, openBudget } from "../health/aggregate.mjs";
import { consoleData, consoleHtml } from "../console/build.mjs";

const config = { base: "https://mcp.admetos.invalid", issuer: "https://accounts.admetos.invalid" };
const digest = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);

async function checkZip(bytes, files, type) {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const match = [...files.keys()].filter(name => type === "kit" || name.startsWith(type + "/"));
  const entry = name => type === "kit" ? name : name.slice(type.length + 1);
  assert.deepEqual(Object.keys(zip.files).sort(), match.map(entry).sort());
  for (const name of match) {
    assert.ok(Buffer.from(files.get(name)).equals(await zip.file(entry(name)).async("nodebuffer")), name);
  }
}

test("offline packages and full kits match every CLI file on both surfaces", async () => {
  const { assets } = await consoleData(config);
  for (const surface of ["core", "all"]) {
    const setup = { ...config, workspace: "studio-42", surface,
      ...(surface === "all" ? { product: registry.products } : {}) };
    const canonical = await render(setup);
    const sums = new Set();
    for (const type of clients.keys()) {
      const result = await artifact(JSZip, assets, setup, type);
      assert.equal(digest(result.bytes), result.digest);
      assert.ok(!sums.has(result.digest), "Every host profile has a different package");
      sums.add(result.digest);
      await checkZip(result.bytes, canonical, type);
    }
    await assert.rejects(artifact(JSZip, assets, setup, "../chatgpt"));
    await assert.rejects(artifact(JSZip, assets, { ...setup, workspace: "../other" }, "kit"));
  }
});

test("CLI and browser produce identical ZIPs and verify only an independently selected exact build", async t => {
  const tmp = await mkdtemp(join(tmpdir(), "admetos-mcp-zip-"));
  t.after(() => rm(tmp, { force: true, recursive: true }));
  const run = (...args) => spawnSync("python3", ["-B", ...args], {
    cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8",
  });
  const { assets } = await consoleData(config);
  for (const surface of ["core", "all"]) {
    const options = { ...config, workspace: "studio-42", surface, product: surface === "all" ? ["research", "drive"] : [] };
    const out = join(tmp, "files-" + surface);
    const destination = join(tmp, "zips-" + surface);
    await build({ ...options, out });
    const made = run("pack.py", out, destination, "--kit");
    assert.equal(made.status, 0, made.stderr);
    for (const client of clients.keys()) {
      const file = join(destination, "admetos-" + client + "-" + version + ".zip");
      const result = await artifact(JSZip, assets, options, client);
      const bytes = await readFile(file);
      assert.equal(digest(bytes), result.digest, client + " / " + surface);
      assert.ok(bytes.equals(result.bytes));
      const verify = (path, o = options, host = client) => run("verify.py", path,
        "--workspace", o.workspace, "--surface", o.surface, "--base", o.base, "--issuer", o.issuer, "--client", host,
        ...o.product.flatMap(id => ["--product", id]));
      const checked = verify(file);
      assert.equal(checked.status, 0, checked.stderr);
      assert.deepEqual(JSON.parse(checked.stdout), {
        verified: true, client, version, surface, bytes: bytes.length, sha256: result.digest,
      });
      if (client === "chatgpt" && surface === "all") {
        assert.equal(verify(file, { ...options, product: [] }).status, 1);
        assert.equal(verify(file, { ...options, product: ["billing", "drive"] }).status, 1);
        assert.equal(verify(file, { ...options, product: ["drive", "research"] }).status, 0);
      }
      if (client !== "chatgpt" || surface !== "core") continue;
      for (const different of [
        { workspace: "other" }, { issuer: "https://sign-in.invalid" }, { base: "https://other.invalid" }, { surface: "all" },
      ]) assert.equal(verify(file, { ...options, ...different }).status, 1);
      assert.equal(verify(file, options, "claude").status, 1);
      const altered = join(tmp, "changed.zip");
      bytes[bytes.length - 1] ^= 1;
      await writeFile(altered, bytes);
      const failed = verify(altered);
      assert.equal(failed.status, 1);
      assert.equal(failed.stdout, "");
      assert.doesNotMatch(failed.stderr, /studio-42|changed\.zip/);
      await writeFile(altered, "unrelated data");
      assert.equal(verify(altered).status, 1);
      const link = join(tmp, "linked.zip");
      await symlink(file, link);
      assert.equal(verify(link).status, 1);
      assert.equal(verify(join(tmp, "absent.zip")).status, 2);
      assert.equal(verify(file, { ...options, workspace: "../untrusted" }).status, 2);
    }
  }
});

test("operator page embeds the real inventory and decisions with a locked-down content policy", async () => {
  const html = await consoleHtml(config);
  for (const item of release.products) {
    if (item.guide) {
      assert.ok(html.includes(item.guide.reviewId));
      assert.ok(html.includes(item.registeredBinding) && html.includes(item.listingDigest));
    }
    for (const hash of Object.values(item.definitions)) assert.ok(!html.includes(hash));
  }
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.match(policy, /default-src 'none'; connect-src 'none'/);
  assert.doesNotMatch(policy, /unsafe-|https?:|blob:/);
  assert.doesNotMatch(html, /<script\s+src|@@(DATA|SCRIPT|STYLES|POLICY)@@|<form|<iframe/i);
  for (const tag of ["script", "style"]) {
    const bytes = new RegExp("<" + tag + ">([\\s\\S]+?)</" + tag + ">").exec(html)[1];
    assert.ok(policy.includes(tag + "-src 'sha256-" + digest(bytes, "base64") + "'"));
  }
  const data = JSON.parse(/id="source" type="application\/json">([^<]+)<\/script>/.exec(html)[1]);
  assert.deepEqual(data.settings, config);
  const paths = Object.keys(data.assets);
  assert.deepEqual(paths, [...paths].sort(), "The embedded release must have a stable byte order");
  assert.equal(digest(await consoleHtml(config)), digest(html));
  assert.equal(new Set(data.tools.map(t => t.name)).size, data.tools.length);
  assert.ok(data.tools.length >= 125 && data.decisions.length >= 1964);
  const records = [...new Set(data.decisions.map(d => d.adr))];
  assert.deepEqual(data.areas.map(([id]) => id), records);
  assert.ok(data.areas.every(([, label]) => label.trim().length > 0));
  assert.throws(() => decisionTopics([...data.decisions, { adr: "9999" }]), /operator topics/);
  assert.throws(() => decisionTopics(data.decisions.filter(d => d.adr !== records.at(-1))), /operator topics/);
  const choices = data.tools.filter(t => t.readList);
  assert.ok(choices.length && choices.every(t => t.effect === "read" && !t.extra.includes("credential")));
  assert.ok(choices.some(t => t.name === "drive_list_files"));
  assert.ok(!choices.some(t => t.name === "research_get_task" || t.name === "research_catalog_describe"));
  assert.ok(data.measurements.some(x => x.name === "Core tools"));
  assert.ok(data.measurements.some(x => x.name === "Key list, same verified key"));
  await assert.rejects(consoleData({ issuer: "https://user@example.org" }));
});

function pausedWithApproval(buffer) {
  const json = buffer.toString().replace('"readGrantLimit":3', '"safety":"paused"').replace('"graph":false',
    '"changeApproval":{"changes":{"admins":0,"people":2},"irreversible":{"admins":1,"people":3}},"graph":false');
  const limits = [{ app: "private-app", binding: "sha256:" + "a".repeat(64), rules: [
    { allow: ["hidden.example"], name: "recipient", tool: "private_tool", type: "domain" },
  ] }];
  return Buffer.from(json.replace('"graph":false', '"graph":false,"inputLimits":' + JSON.stringify(limits)));
}

async function compareReceipts(page, view) {
  const receipt = revision => {
    // The exact canonical key order is part of the receipt contract.
    const entry = {
      boundary: { apps: [{
        app: "private-app", binding: "sha256:" + (revision === 1 ? "a" : "b").repeat(64),
        scopes: ["drive:read"], tools: ["private_tool"],
      }], graph: false, mode: "custom", version: 1 },
      format: "admetos.mcp.selection/v1", nonce: "00000000-0000-4000-8000-00000000000" + revision,
      organizationId: "private-org", revision, target: ["person", "private-id"], updatedAt: 1800000000000,
    };
    const buffer = Buffer.from(JSON.stringify(entry));
    return { buffer, name: revision + ".json", mimeType: "application/json" };
  };
  const earlier = receipt(1);
  const later = receipt(3);
  await page.click("#receipts summary");
  assert.ok(await page.isDisabled("#compare-files"));
  await page.setInputFiles("#receipt-before", earlier);
  await page.setInputFiles("#receipt-after", later);
  const check = async state => {
    await page.click("#compare-files");
    await page.waitForFunction(want => document.querySelector("#comparison-status").dataset.result === want, state);
  };
  await page.fill("#digest-before", "sha256:" + digest(earlier.buffer));
  await page.fill("#digest-after", "sha256:" + digest(earlier.buffer));
  await check("failed");
  assert.ok(await page.isHidden("#comparison-details"));
  await page.fill("#digest-after", "sha256:" + digest(later.buffer));
  await check("verified");
  const result = await page.textContent("#comparison-details");
  assert.match(result, /Intermediate revisions omitted · 1/);
  assert.match(result, /May allow more · app versions/);
  assert.match(result, /May allow less · app versions/);
  assert.doesNotMatch(result, /private-|private_tool|sha256:/);
  await page.locator("#comparison-status").scrollIntoViewIfNeeded();
  await view("receipts");
  const pause = file => ({ ...file, buffer: Buffer.from(file.buffer.toString().replace(
    '"mode":"custom"', '"mode":"custom","safety":"paused"')) });
  const held = [pause(earlier), pause(later)];
  held[0].buffer = pausedWithApproval(held[0].buffer);
  for (const [i, id] of ["before", "after"].entries()) {
    await page.setInputFiles("#receipt-" + id, held[i]);
    await page.fill("#digest-" + id, "sha256:" + digest(held[i].buffer));
  }
  await check("verified");
  const limited = await page.textContent("#comparison-details");
  assert.match(limited, /Safety limit · paused → paused/);
  assert.match(limited, /Irreversible actions · 3 people including 1 admin → no added minimum/);
  assert.match(limited, /Change input limits · 1 → 0/);
  assert.match(limited, /may allow new input values/);
  assert.doesNotMatch(limited, /hidden\.example/);
  assert.match(limited, /Change preview · required → no extra requirement here/);
  assert.match(limited, /The later revision relaxes the safety limit/);
  assert.match(limited, /Saved choices beneath the safety limit differ/);
  assert.match(limited, /Without the safety limit, may allow more · app versions/);
  assert.doesNotMatch(limited, /private-|private_tool|sha256:/);
  await page.fill("#digest-after", "");
  assert.ok(await page.isHidden("#comparison-details"));
  assert.equal(await page.textContent("#comparison-details"), "");
  await page.click("#receipts summary");
  await page.waitForFunction(() => !document.querySelector("#receipt-before").files.length);
  assert.equal(await page.inputValue("#digest-before"), "");
}

async function readList(page, view) {
  await page.click("#read-builder > summary");
  assert.ok(await page.isHidden("#read-plan"));
  const apps = () => page.locator("#read-app option").allTextContents();
  assert.equal(await page.inputValue("#read-person"), "member");
  assert.ok(!(await apps()).includes("Billing"));
  assert.ok(!(await apps()).includes("Research"));
  assert.ok(!(await apps()).includes("Messaging"));
  await page.click("#comparison-plan > summary");
  assert.deepEqual(await page.locator("#workflow-picker option").allTextContents(), workflows.map(w => w.title));
  await page.click("#comparison-plan details > summary");
  for (const role of ["member", "admin", "agent", "owner"]) {
    await page.selectOption("#read-person", role);
    for (const w of workflows) {
      await page.selectOption("#workflow-picker", w.id);
      assert.equal(await page.textContent("#workflow-question"), w.question);
      assert.equal(await page.textContent("#workflow-id"), w.reviewId);
      assert.deepEqual(await page.locator("#workflow-steps code").allTextContents(), w.steps.map(t => t.name));
      assert.deepEqual(JSON.parse(await page.inputValue("#workflow-check")), {
        reads: w.steps.map(t => t.name), includeReadGuards: true,
      });
      assert.equal(await page.isEnabled("#workflow-use"), w.readList && w.audiences.includes(role));
      if (!w.audiences.includes(role)) assert.match(await page.textContent("#workflow-status"), /cannot use every read/);
      else if (!w.readList) assert.match(await page.textContent("#workflow-status"), /Manual review/);
      assert.equal(await page.inputValue("#read-output"), "");
    }
  }
  await page.selectOption("#read-person", "member");
  await page.selectOption("#workflow-picker", "project-status");
  await page.click("#workflow-select");
  const args = await page.locator("#workflow-check").evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd));
  assert.equal(args, '{"reads":["connections_linear_list_linear_issues","collab_list_threads"],"includeReadGuards":true}');
  assert.match(await page.textContent("#workflow-mode"), /Require readCheck 2/);
  await page.selectOption("#workflow-kind", "budget");
  assert.deepEqual(JSON.parse(await page.inputValue("#workflow-check")),
    { reads: JSON.parse(args).reads, includeReadBudget: true });
  assert.match(await page.textContent("#workflow-mode"), /readCheck 3 and fits true/);
  await page.selectOption("#workflow-kind", "inspect");
  assert.equal(await page.inputValue("#workflow-check"), '{"reads":["connections_linear_list_linear_issues","collab_list_threads"]}');
  assert.match(await page.textContent("#workflow-mode"), /Inspection only/);
  assert.equal(await page.inputValue("#read-output"), "");
  await page.selectOption("#workflow-kind", "guards");
  assert.equal(await page.inputValue("#workflow-check"), args);
  await page.locator("#workflow-picker").evaluate(el => el.scrollIntoView({ block: "start" }));
  await view("workflows");
  await page.click("#workflow-use");
  assert.equal(await page.inputValue("#read-output"),
    "admetos.read-list/v1 person\ncollab_list_threads collab:read\nconnections_linear_list_linear_issues connections:use\n");
  assert.ok(await page.locator("#read-output").evaluate(el => el === document.activeElement));
  assert.match(await page.textContent("#read-mixed"), /connections:use/);
  await page.click("#read-delivery > summary");
  assert.equal(await page.inputValue("#read-group-cap"), "0");
  assert.match(await page.textContent("#read-group-summary"), /No plan fits/);
  assert.ok(await page.isHidden("#read-group-members"));
  await page.selectOption("#read-group-cap", "1");
  assert.equal(await page.textContent("#read-group-summary"), "1 request · 2 app listings · 1 mixed");
  assert.deepEqual((await page.locator("#read-group-members code").allTextContents()).sort(),
    ["collab_list_threads", "connections_linear_list_linear_issues"]);
  await page.click("#read-delivery > summary");
  await page.click("#comparison-plan > summary");
  await page.selectOption("#workflow-picker", "file-discussion");
  assert.ok(await page.isDisabled("#workflow-use"));
  assert.match(await page.textContent("#workflow-status"), /Clear the current/);
  assert.match(await page.inputValue("#read-output"), /connections_linear/);
  await page.click("#read-reset");
  assert.ok(await page.isEnabled("#workflow-use"));
  await page.click("#comparison-plan > summary");
  await page.selectOption("#read-app", "Drive");
  const check = name => page.locator('#read-options input[value="' + name + '"]');
  assert.equal(await check("drive_create_folder").count(), 0);
  await check("drive_list_files").check();
  await page.selectOption("#read-app", "Collab");
  await check("collab_list_threads").check();
  await check("collab_list_comments").check();
  await check("collab_recent_notifications").check();
  assert.equal(await page.textContent("#read-count"), "4 reads · 2 apps");
  assert.deepEqual(await page.locator("#read-scopes dd").allTextContents(), ["collab:inbox + collab:read", "drive:read"]);
  const expected = "admetos.read-list/v1 person\ncollab_list_comments collab:read\ncollab_list_threads collab:read\n" +
    "collab_recent_notifications collab:inbox\ndrive_list_files drive:read\n";
  assert.equal(await page.inputValue("#read-output"), expected);
  await page.locator("#read-count").evaluate(el => el.scrollIntoView({ block: "center" }));
  await view("reads");
  await page.click("#read-select");
  assert.equal(await page.locator("#read-output").evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), expected);
  const [file] = await Promise.all([page.waitForEvent("download"), page.click("#read-save")]);
  assert.equal(file.suggestedFilename(), "admetos-reads-person.txt");
  assert.equal(await readFile(await file.path(), "utf8"), expected);
  await page.click("#read-checks > summary");
  assert.ok(await page.isHidden("#read-check-picker"));
  assert.ok(await page.locator("#read-ticket-option").evaluate(el => el.disabled));
  assert.ok(await page.isHidden("#read-check-next"));
  assert.deepEqual(JSON.parse(await page.inputValue("#read-check-args")), {
    reads: ["collab_list_comments", "collab_list_threads", "collab_recent_notifications", "drive_list_files"],
    includeReadGuards: true,
  });
  for (const role of ["admin", "owner"]) {
    await page.selectOption("#read-person", role);
    assert.ok(await page.isHidden("#read-plan"));
    assert.equal(await page.inputValue("#read-check-args"), "");
    assert.ok(!(await page.locator("#read-checks").evaluate(el => el.open)));
    assert.ok((await apps()).includes("Billing"));
    await page.selectOption("#read-app", "Billing");
    await check("billing_org_budgets").check();
    assert.equal(await page.inputValue("#read-output"), "admetos.read-list/v1 person\nbilling_org_budgets billing:summary\n");
    assert.equal(await page.textContent("#coverage-title"), "1 other tool matches these scopes");
    assert.deepEqual(await page.locator("#coverage-list code").allTextContents(), ["billing_wallet_summary"]);
    await check("billing_wallet_summary").check();
    assert.ok(await page.isHidden("#read-coverage"));
  }
  await page.selectOption("#read-person", "agent");
  assert.ok(await page.isHidden("#read-plan"));
  assert.ok(!(await apps()).includes("Billing"));
  assert.ok(await page.isDisabled("#read-reset"));
  await page.selectOption("#read-app", "Messaging");
  await check("messaging_peek").check();
  assert.equal(await page.inputValue("#read-output"), "admetos.read-list/v1 agent\nmessaging_peek messaging:read\n");
  await page.click("#read-reset");
  assert.equal(await page.inputValue("#read-output"), "");
  await page.selectOption("#read-app", "Connections");
  await check("connections_cloudflare_list_accounts").check();
  assert.ok(await page.isVisible("#read-mixed"));
  assert.match(await page.textContent("#read-mixed"), /connections:use/);
  assert.match(await page.textContent("#coverage-title"), /other tools match these scopes .*actions/);
  await page.click("#coverage-title");
  assert.ok((await page.locator("#coverage-list code").allTextContents()).includes("connections_cloudflare_create_dns_record"));
  assert.ok(!(await page.locator("#coverage-list code").allTextContents()).includes("connections_cloudflare_list_accounts"));
  assert.ok(!(await page.inputValue("#read-output")).includes("create_dns_record"));
  await page.locator("#coverage-title").evaluate(el => el.scrollIntoView({ block: "center" }));
  await view("scope-coverage");
  await page.selectOption("#read-person", "member");
  assert.ok(!(await apps()).includes("Billing"));
  assert.ok(!(await page.locator("#read-coverage").evaluate(el => el.open)));
  assert.ok(await page.isHidden("#read-mixed"));
  assert.equal(await page.inputValue("#read-output"), expected);
  await page.selectOption("#read-app", "Drive");
  assert.ok(await check("drive_list_files").isChecked());
  await check("drive_list_files").uncheck();
  assert.equal(await page.textContent("#read-count"), "3 reads · 1 app");
  await page.click("#clear");
  assert.equal(await page.textContent("#read-count"), "3 reads · 1 app");
  const drive = ["drive_get_bulk_plan", "drive_get_file", "drive_list_activity", "drive_list_files",
    "drive_read_file", "drive_search_files"];
  for (const name of drive) await check(name).check();
  await page.click("#read-checks > summary");
  assert.equal(await page.textContent("#read-check-summary"), "2 requests · 2 app listings with all reads available and an empty cache.");
  assert.equal(await page.textContent("#read-check-apps"), "Collab");
  assert.deepEqual(JSON.parse(await page.inputValue("#read-check-args")), {
    reads: ["collab_list_comments", "collab_list_threads", "collab_recent_notifications"], includeReadGuards: true,
  });
  await page.click("#read-check-next");
  assert.equal(await page.textContent("#read-check-apps"), "Drive");
  assert.ok(await page.isDisabled("#read-check-next"));
  await page.click("#read-check-select");
  const copied = await page.locator("#read-check-args").evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd));
  assert.deepEqual(JSON.parse(copied), { reads: drive, includeReadGuards: true });
  await page.selectOption("#read-check-kind", "budget");
  assert.deepEqual(JSON.parse(await page.inputValue("#read-check-args")), { reads: drive, includeReadBudget: true });
  assert.match(await page.textContent("#read-check-mode"), /Never add shared counts/);
  assert.ok(await page.locator("#read-check-args").evaluate(el => el.scrollTop === 0 && el.scrollHeight <= el.clientHeight + 1));
  await page.locator("#read-checks").evaluate(el => el.scrollIntoView({ block: "start" }));
  await view("read-checks");
  assert.ok(await page.locator("#read-ticket-option").evaluate(el => !el.disabled));
  await page.selectOption("#read-check-kind", "plan");
  assert.ok(await page.isHidden("#read-check-picker"));
  assert.ok(await page.isHidden("#read-check-next"));
  assert.equal(await page.textContent("#read-check-apps"), "Collab · Drive");
  assert.match(await page.textContent("#read-check-summary"), /^1 request · 2 rate units · 2 app listings/);
  assert.match(await page.textContent("#read-check-mode"), /readCheck 4 with complete and fits both true.*requireAllTickets/);
  await page.click("#read-check-select");
  const ticketReads = ["collab_list_comments", "collab_list_threads", "collab_recent_notifications", ...drive];
  const ticketArgs = await page.locator("#read-check-args").evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd));
  assert.deepEqual(JSON.parse(ticketArgs), { ticketReads });
  await page.locator("#read-checks").evaluate(el => el.scrollIntoView({ block: "start" }));
  await view("read-ticket-plan");
  await page.selectOption("#read-check-kind", "guards");
  await page.selectOption("#read-check-group", "0");
  assert.equal(await page.textContent("#read-check-apps"), "Collab");
  assert.ok(await page.isEnabled("#read-check-next"));
  await page.selectOption("#read-check-kind", "plan");
  for (const name of drive.slice(0, 3)) await check(name).uncheck();
  assert.equal(await page.inputValue("#read-check-kind"), "plan");
  assert.ok(await page.locator("#read-ticket-option").evaluate(el => el.disabled));
  assert.ok(await page.isDisabled("#read-check-select"));
  assert.equal(await page.inputValue("#read-check-args"), "");
  assert.match(await page.textContent("#read-check-mode"), /needs 7 to 12/);
  await page.click("#read-reset");
  assert.equal(await page.textContent("#read-count"), "0 reads · 0 apps");
  assert.equal(await page.inputValue("#read-check-args"), "");
  assert.ok(await page.isHidden("#read-delivery"));
  assert.equal(await page.locator("#read-group-members code").count(), 0);
  for (const app of ["Collab", "Drive", "Candor"]) {
    await page.selectOption("#read-app", app);
    const inputs = page.locator("#read-options input");
    await inputs.nth(0).check();
    await inputs.nth(1).check();
  }
  const approved = await page.inputValue("#read-output");
  await page.click("#read-delivery > summary");
  assert.equal(await page.inputValue("#read-group-cap"), "0");
  assert.equal(await page.textContent("#read-group-summary"), "3 requests · 3 app listings · 0 mixed");
  assert.ok(await page.isHidden("#read-group-picker"));
  assert.equal(await page.textContent("#wave-count"), "3");
  assert.equal(await page.textContent("#wave-peak"), "2");
  assert.equal(await page.inputValue("#read-wave-parallel"), "1");
  assert.equal(await page.inputValue("#read-wave-reads"), "");
  await page.selectOption("#read-wave-parallel", "2");
  assert.equal(await page.textContent("#wave-count"), "2");
  assert.equal(await page.textContent("#wave-peak"), "4");
  assert.deepEqual(await page.locator("#read-group-members .wave-label").allTextContents(), ["Wave 1", "Wave 2", "Wave 2"]);
  await page.selectOption("#read-group-cap", "2");
  assert.equal(await page.textContent("#read-group-summary"), "4 fewer requests and 2 fewer app listings than 6 separate reads.");
  assert.equal(await page.locator("#read-group-members li").count(), 2);
  assert.equal(await page.textContent("#wave-count"), "1");
  assert.equal(await page.textContent("#wave-peak"), "6");
  assert.equal(await page.textContent("#wave-requests"), "2");
  assert.deepEqual((await page.locator("#read-group-members code").allTextContents()).sort(),
    approved.trim().split("\n").slice(1).map(s => s.split(" ")[0]));
  await page.locator("#read-delivery").evaluate(el => el.scrollIntoView({ block: "start" }));
  await view("read-delivery");
  await page.selectOption("#read-group-plan", "1");
  assert.equal(await page.textContent("#read-group-summary"), "3 fewer requests and 3 fewer app listings than 6 separate reads.");
  await page.selectOption("#read-wave-reads", "4");
  await page.selectOption("#read-wave-parallel", "1");
  await page.selectOption("#read-wave-parallel", "3");
  assert.equal(await page.inputValue("#read-wave-reads"), "4");
  assert.equal(await page.inputValue("#read-group-cap"), "2");
  await page.selectOption("#read-wave-reads", "2");
  assert.equal(await page.textContent("#wave-count"), "3");
  assert.equal(await page.textContent("#wave-peak"), "2");
  assert.ok(await page.isHidden("#read-group-picker"));
  assert.equal(await page.inputValue("#read-output"), approved);
  await page.locator("#read-options input").nth(0).uncheck();
  assert.equal(await page.inputValue("#read-group-cap"), "0");
  assert.equal(await page.inputValue("#read-wave-parallel"), "1");
  assert.equal(await page.inputValue("#read-wave-reads"), "");
  assert.ok(!(await page.locator("#read-delivery").evaluate(el => el.open)));
  assert.equal(await page.locator("#read-group-members code").count(), 0);
  await page.click("#read-delivery > summary");
  await page.selectOption("#read-wave-reads", "2");
  assert.match(await page.textContent("#read-group-summary"), /even number/);
  assert.ok(await page.isHidden("#wave-comparison"));
  await page.click("#read-reset");
  await page.click("#read-builder > summary");
}

async function health(page, view, full) {
  const load = async (button, data, selector, prefix) => {
    const [dialog] = await Promise.all([page.waitForEvent("filechooser"), page.click(button)]);
    await dialog.setFiles({ name: "private-fixture.json", mimeType: "application/json",
      buffer: Buffer.from(typeof data === "string" ? data : JSON.stringify(data)) });
    await page.waitForFunction(([key, text]) => document.querySelector(key).textContent.startsWith(text), [selector, prefix]);
  };
  const rows = [];
  for (let i = 0; i < 880; i++) {
    const search = i % 2 === 0;
    rows.push(JSON.stringify({
      schema: "admetos.mcp.telemetry/v1", service: "mcp", msg: "request", method: "POST", path: "/:workspace",
      status: 200, ms: search ? 31 : 97, ignored: "<img src=private-fixture>",
      "admetos.mcp.operation": search ? "admetos_search" : "admetos_call",
      "admetos.mcp.principal": "person", "admetos.mcp.protocol": "stateless",
      "admetos.mcp.outcome": i === 1 ? "tool_error" : "result",
      ...(search ? { "admetos.catalog.apps": 8, "admetos.catalog.unavailable": i === 2 ? 1 : 0,
        "admetos.catalog.hits": 7, "admetos.catalog.loads": 1 } : {}),
    }));
  }
  rows.push(JSON.stringify({ schema: "admetos.mcp.telemetry/v1", service: "mcp", msg: "gateway", event: "mcp.app_unavailable" }));
  const input = rows.join("\n");
  assert.ok(input.length > 256 * 1024);
  const targets = { schema: "admetos.mcp.budget/v1",
    rules: [{ operation: "all", minimumRequests: 880, maxP95Ms: 90, maxPartialPagePpm: 0 }] };
  await page.click("#health summary");
  await load("#health-open", input, "#health-status", "880 requests");
  assert.match(await page.textContent("#health-metrics"), /p95 time97 ms/);
  await page.selectOption("#health-group", "admetos_search");
  assert.match(await page.textContent("#health-metrics"), /p95 time31 ms/);
  assert.match(await page.textContent("#health-metrics"), /Partial pages1 of 440/);
  assert.equal(await page.textContent("#health-counts"), "mcp.app_unavailable1");
  assert.equal(await page.inputValue("#health-input"), "");
  await load("#health-targets", targets, "#health-outcome", "2 of 3");
  assert.equal(await page.locator("#health-checks li").count(), 2);
  assert.doesNotMatch(await page.textContent("#health"), /private-fixture/);
  await page.locator("#health-status").evaluate(el => el.scrollIntoView());
  await view("health");
  const [file] = await Promise.all([page.waitForEvent("download"), page.click("#health-save")]);
  const data = await readFile(await file.path(), "utf8");
  assert.equal(file.suggestedFilename(), "admetos.mcp.health.json");
  const report = await collectHealth([Buffer.from(input)]);
  assert.deepEqual(JSON.parse(data), { ...report, evaluation: checkBudget(report, targets) });
  assert.doesNotMatch(data, /private-fixture/);
  if (full) {
    await load("#health-targets", { ...targets, rules: [{ operation: "all", minimumRequests: 1, maxP95Ms: 97 }] },
      "#health-outcome", "This sample met");
    assert.equal(await page.locator("#health-checks li").count(), 0);
    await load("#health-targets", { unexpected: "private-fixture" }, "#health-outcome", "Targets were not applied");
    await load("#health-open", input + "\nprivate-fixture", "#health-status", "A complete sample");
    assert.equal(await page.isVisible("#health-result"), false);
    assert.equal(await page.textContent("#health-metrics"), "");
    assert.doesNotMatch(await page.textContent("#health"), /private-fixture/);
  }
  await page.click("#health-clear");
  assert.equal(await page.isVisible("#health-result"), false);
  assert.equal(await page.textContent("#health-status"), "");
  assert.equal(await page.locator("#health-group option").count(), 0);

  const sample = {
    schema: "admetos.mcp.budget/v2",
    rules: [{ operation: "all", minimumRequests: 880, maxServerFailurePpm: 5000, maxToolErrorPpm: 10000 }],
    sample: { operation: "all", riskPpm: 50000, maxBad: { maxServerFailurePpm: 0, maxToolErrorPpm: 1 } },
  };
  if (full) {
    await load("#health-plan", targets, "#health-size", "Cannot plan");
    await load("#health-plan", { ...sample, rules: [{ ...sample.rules[0], maxServerFailurePpm: 1 }] },
      "#health-size", "No supported");
    assert.equal(await page.isVisible("#health-trial"), false);
  }
  await load("#health-plan", sample, "#health-size", "Plan exactly 880 requests");
  const prepared = await openBudget(Buffer.from(JSON.stringify(sample)));
  assert.equal(await page.textContent("#health-id"), prepared.plan.budgetId);
  assert.equal(await page.locator("#health-rates li").count(), 2);
  assert.equal(await page.inputValue("#health-proposal"), "");
  assert.match(await page.textContent("#health-model"), /5%/);
  await page.locator("#health-size").evaluate(el => el.scrollIntoView({ block: "center" }));
  await view("sample-plan");
  const [plan] = await Promise.all([page.waitForEvent("download"), page.click("#health-export")]);
  assert.deepEqual(JSON.parse(await readFile(await plan.path(), "utf8")), prepared.plan);
  assert.equal(plan.suggestedFilename(), "admetos.mcp.sample.json");
  await load("#health-open", input, "#health-status", "880 requests");
  assert.equal(await page.textContent("#health-targets"), "Check planned targets");
  await page.click("#health-targets");
  assert.match(await page.textContent("#health-outcome"), /^This sample met all 6 targets/);
  const [result] = await Promise.all([page.waitForEvent("download"), page.click("#health-save")]);
  assert.deepEqual(JSON.parse(await readFile(await result.path(), "utf8")).evaluation, prepared.check(report));
  await load("#health-open", rows.slice(1).join("\n"), "#health-status", "879 requests");
  await page.click("#health-targets");
  assert.match(await page.textContent("#health-checks"), /879 requests recorded, exactly 880 planned/);
  assert.doesNotMatch(await page.textContent("#health"), /private-fixture/);
  await page.click("#health-clear");
  assert.equal(await page.textContent("#health-id"), "");
  assert.equal(await page.textContent("#health-targets"), "Check targets");
  assert.equal(await page.isVisible("#health-plan"), true);
  assert.equal(await page.isVisible("#health-trial"), false);
  if (full) {
    const changed = { ...sample, rules: [{ ...sample.rules[0], maxServerFailurePpm: 1000 }] };
    await load("#health-plan", changed, "#health-size", "Plan exactly 3,688 requests");
    assert.notEqual(await page.textContent("#health-id"), prepared.plan.budgetId);
    await page.click("#health-clear");
  }
}

async function review(page, view, full) {
  await page.click("a[href='#onboard']");
  await view("review");
  const enabled = selector => page.isEnabled(selector);
  const read = async selector => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.click(selector)]);
    const text = await readFile(await file.path(), "utf8");
    const value = JSON.parse(text);
    assert.equal(text, JSON.stringify(value, null, 2) + "\n");
    return { name: file.suggestedFilename(), value };
  };
  const markdown = async (button, filename) => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.click(button)]);
    assert.equal(file.suggestedFilename(), filename);
    return readFile(await file.path());
  };
  const load = async (button, data) => {
    const [dialog] = await Promise.all([page.waitForEvent("filechooser"), page.click(button)]);
    const md = button.startsWith("#guide-");
    await dialog.setFiles({ name: md ? "workflow.md" : "fixture.json", mimeType: md ? "text/markdown" : "application/json",
      buffer: Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data)) });
    await page.waitForFunction(() => !document.getElementById("workbench").inert);
  };
  const role = value => '#review-roles input[value="' + value + '"]';
  const actor = value => '#review-actors input[value="' + value + '"]';
  const scope = value => '#review-scopes input[value="' + value + '"]';
  await page.click("#review-demo");
  await page.waitForSelector("#review-editor");
  assert.equal(await page.textContent("#review-name"), "get.note");
  assert.equal(await page.locator("#review-editor input:checked").count(), 0);
  assert.equal(await enabled("#review-apply"), false);
  assert.equal(await enabled("#review-validate"), false);
  await page.check(actor("agent"));
  assert.equal(await page.isVisible("#review-roles"), false);
  await page.check(actor("person"));
  await page.check(scope("context:read"));
  assert.equal(await enabled("#review-apply"), false);
  assert.match(await page.textContent("#review-advice"), /workspace role/);
  await page.check(role("member"));
  assert.equal(await enabled("#review-download"), false);
  await view("review-tool");
  await page.click("#review-apply");
  assert.equal(await page.textContent("#review-name"), "create_note");
  await page.check(actor("agent"));
  await page.check(scope("context:write"));
  assert.equal(await enabled("#review-apply"), false);
  assert.match(await page.textContent("#review-advice"), /people-only/);
  await page.uncheck(actor("agent"));
  await page.check(actor("person"));
  await page.check(role("owner"));
  await page.click("#review-apply");
  await page.click("#review-validate");
  await page.waitForSelector("#review-exports");
  assert.match(await page.textContent("#review-result"), /checks passed/);
  await view("review-check");
  const demo = await read("#review-report");
  assert.equal(demo.name, "notes.report.json");
  assert.equal(demo.value.runtimeChecked, false);
  assert.equal(demo.value.approved, false);

  // The same approved inputs produce the downloadable file and review
  // record. These files must never be activated as an installed skill.
  const prepareSkill = async (pilot = false) => {
    await page.click("#review-guide > summary");
    assert.equal(await page.textContent("#guide-name"), "admetos-app-notes");
    await page.click("#guide-sample");
    await page.waitForSelector("#guide-ready");
    const record = await read("#guide-record");
    assert.equal(record.name, pilot ? "notes.pilot.guide.json" : "notes.guide.json");
    assert.equal(record.value.approved, false);
    assert.equal(record.value.reproduced, false);
    assert.equal(record.value.entry.tools, pilot ? 1 : 2);
    assert.equal(Object.hasOwn(record.value, "text"), false);
    const raw = await markdown("#guide-save", "SKILL.md");
    assert.equal(record.value.entry.digest, "sha256:" + digest(raw));
    assert.equal(record.value.entry.size, raw.length);
    await page.click("#guide-reader > summary");
    assert.equal(await page.textContent("#guide-body"), raw.toString());
    assert.equal(raw.includes("notes_create_note"), !pilot);
    assert.ok(raw.includes("notes_get.note"));
    assert.equal(await page.textContent("#guide-id"), record.value.reviewId);
    await page.click("#guide-reader > summary");
    return { raw, id: record.value.reviewId };
  };
  const complete = await prepareSkill();
  await page.click("#guide-compare > summary");
  assert.equal(await enabled("#guide-check"), false);
  await page.fill("#guide-expected", complete.id);
  await load("#guide-check", complete.raw);
  assert.match(await page.textContent("#guide-verified"), /match this release/);
  await page.locator("#guide-status").evaluate(el => el.scrollIntoView({ block: "center" }));
  await view("guide-review");
  await page.fill("#guide-expected", "sha256:" + "0".repeat(64));
  assert.equal(await page.textContent("#guide-verified"), "");
  await load("#guide-check", complete.raw);
  assert.match(await page.textContent("#guide-verified"), /Could not verify/);
  await page.fill("#guide-expected", complete.id);
  const edited = Buffer.from(complete.raw);
  edited[edited.length - 1] = 13;
  await load("#guide-check", edited);
  assert.match(await page.textContent("#guide-verified"), /Could not verify/);
  await page.click("#review-undo");
  assert.equal(await page.textContent("#guide-body"), "");
  assert.equal(await page.inputValue("#guide-expected"), "");
  assert.equal(await page.isVisible("#review-exports"), false);
  assert.equal(await enabled("#review-validate"), false);
  assert.ok(await page.isVisible("#review-pilot"));
  await page.click("#review-pilot summary");
  assert.equal(await enabled("#pilot-check"), false);
  assert.equal(await page.locator("#pilot-options input").count(), 1);
  await page.check('#pilot-options input[value="get.note"]');
  assert.match(await page.textContent("#pilot-count"), /1 included .* 1 deferred/);
  await page.click("#pilot-check");
  await page.waitForSelector("#review-exports");
  await view("review-pilot");
  const pilot = await read("#review-report");
  assert.deepEqual(pilot.value.selected, ["get.note"]);
  assert.deepEqual(pilot.value.deferred, ["create_note"]);
  assert.equal(pilot.name, "notes.pilot.report.json");
  assert.equal(pilot.value.readTicket, "fixed-single-use");
  assert.match(await page.textContent("#pilot-ticket-help"), /shared ticket store/);
  assert.equal(pilot.value.approved, false);
  const subset = await read("#review-candidate");
  assert.equal(subset.name, "notes.pilot.candidate.json");
  assert.deepEqual(subset.value.mcp.tools.map(t => t.name), ["get.note"]);
  assert.equal(subset.value.mcp.tools[0].readTicket, "fixed-single-use");
  const subsetSkill = await prepareSkill(true);
  assert.notEqual(subsetSkill.id, complete.id);
  assert.equal(await page.textContent("#guide-verified"), "");
  for (const level of ["single-use", "none"]) {
    await page.selectOption("#pilot-ticket", level);
    assert.equal(await page.isVisible("#review-exports"), false);
    assert.equal(await page.inputValue("#guide-expected"), "");
    await page.click("#pilot-check");
    await page.waitForSelector("#review-exports");
    const changed = await read("#review-candidate");
    assert.equal(changed.value.mcp.tools[0].readTicket, level === "none" ? undefined : level);
    const status = await read("#review-report");
    assert.notEqual(status.value.registeredBinding, pilot.value.registeredBinding);
    assert.notEqual(status.value.definitionDigest, pilot.value.definitionDigest);
  }
  await page.uncheck("#pilot-options input");
  assert.equal(await page.isVisible("#review-exports"), false);
  assert.equal(await enabled("#pilot-check"), false);
  const partial = await read("#review-download");
  assert.equal(partial.name, "notes.plan.json");
  assert.equal(partial.value.tools[1].access, null);
  await page.click("#review-close");
  if (!full) return;

  // One pre-existing declaration, one new decision. The manifest
  // extension must survive export without being printed in this page.
  const fixture = async name => JSON.parse(await readFile(new URL(
    "../../../packages/conformance/test/fixtures/" + name, import.meta.url), "utf8"));
  const source = await fixture("mcp-app.json");
  const list = await fixture("mcp-listing.json");
  source.extension = { private: "fixture-private-sentinel" };
  const protocol = source.mcp.protocolVersion;
  delete source.mcp.protocolVersion;
  source.mcp.tools.push({ name: "get.other", effect: "read" });
  list.tools.push({ ...list.tools[0], name: "get.other" });
  for (const data of [Buffer.from([0x7b,0xff,0x7d]), Buffer.alloc(4 * 1024 * 1024 + 1), { ...partial.value, extra: "no" }]) {
    await load("#open-plan", data);
    assert.ok(await page.isVisible("#review-message"));
    assert.equal(await page.isVisible("#review-work"), false);
  }
  await load("#open-plan", source);
  assert.equal(await page.isVisible("#review-pilot"), false);
  const initial = await read("#review-download");
  assert.deepEqual(initial.value.tools[0].access, source.mcp.tools[0].access);
  assert.doesNotMatch(JSON.stringify(initial.value), /fixture-private-sentinel|example\.org/);
  assert.equal(await page.textContent("#review-name"), "get.other");
  await page.fill("#review-filter", "get_note");
  assert.equal(await enabled(actor("person")), false);
  await page.check("#review-pending");
  assert.ok(await page.isVisible("#review-empty"));
  await page.fill("#review-filter", "read");
  assert.equal(await page.textContent("#review-name"), "get.other");
  await page.click("#review-close");
  await load("#open-plan", initial.value);
  assert.match(await page.textContent("#review-status"), /Draft only/);
  await page.check(actor("person"));
  await page.check(role("admin"));
  await page.check(role("owner"));
  await page.check(scope("context:read"));
  await page.click("#review-apply");
  assert.equal(await enabled("#review-validate"), false);
  const filled = await read("#review-download");
  await page.click("#review-close");
  await load("#open-plan", filled.value);
  assert.equal(await enabled(actor("person")), false);
  await load("#review-attach", { ...source, extension: {} });
  assert.match(await page.textContent("#review-message"), /source differs/);
  assert.equal(await enabled("#review-validate"), false);
  await load("#review-attach", source);
  assert.match(await page.textContent("#review-status"), /Source matched/);
  assert.equal(await enabled(actor("person")), false);
  await page.locator("#review-index button").last().click();
  assert.ok(await enabled(actor("person")));
  assert.equal(await page.isChecked(role("admin")), true);
  assert.equal(await page.isChecked(role("owner")), true);
  assert.equal(await page.isChecked(role("member")), false);
  await load("#review-validate", list.tools.slice(0, 1));
  assert.match(await page.textContent("#review-errors"), /get\.other/);
  assert.equal(await page.isVisible("#review-candidate"), false);
  await load("#review-validate", list);
  assert.ok(await page.isVisible("#review-exports"));
  const candidate = await read("#review-candidate");
  const expected = structuredClone(source);
  expected.mcp.protocolVersion = protocol;
  expected.mcp.tools[1].access = { scopes: ["context:read"], principals: ["person"], personRoles: ["admin", "owner"] };
  assert.equal(candidate.name, "notes.candidate.json");
  assert.deepEqual(candidate.value, expected);
  await page.click("#review-guide > summary");
  assert.ok(await page.isHidden("#guide-sample"));
  const blank = await markdown("#guide-template", "notes.workflow.md");
  const valid = Buffer.from(blank.toString().replace("description: \n", "description: Read a note.\n")
    .replace("# \n", "# Read a note\n") + "Check `notes_get_note` in the current workspace.\n");
  for (const bad of [blank, Buffer.from([0xff]), Buffer.alloc(16385), Buffer.from(valid + "`notes_missing`\n")]) {
    await load("#guide-open", bad);
    assert.ok(await page.isHidden("#guide-ready"));
    assert.match(await page.textContent("#guide-status"), /Could not build/);
  }
  await load("#guide-open", valid);
  const received = await markdown("#guide-save", "SKILL.md");
  assert.ok(received.toString().startsWith(valid.toString()));
  assert.equal(received.includes("fixture-private-sentinel"), false);
  assert.equal(received.includes("Read the title of one workspace note"), false);
  assert.equal(received.includes("notes_get.other"), true);
  await load("#guide-open", blank);
  assert.ok(await page.isHidden("#guide-ready"));
  assert.equal(await page.textContent("#guide-body"), "");
  assert.equal(await page.textContent("#guide-id"), "");
  assert.doesNotMatch(await page.innerText("body"), /fixture-private-sentinel/);
  await load("#review-validate", Buffer.from("bad json"));
  assert.equal(await page.isVisible("#review-exports"), false);
  await page.click("#review-close");
  await load("#open-plan", source);
  const different = structuredClone(filled.value);
  different.tools[0].access.principals = ["agent"];
  await load("#review-attach", different);
  assert.match(await page.textContent("#review-message"), /source differs/);
  assert.equal(await enabled("#review-validate"), false);
  await load("#review-attach", filled.value);
  assert.ok(await enabled("#review-validate"));
  await page.click("#review-close");
  // A local candidate with both reads available. Only an explicit
  // subset can enter the pilot and an unrelated file cannot pass.
  const legacy = structuredClone(source);
  delete legacy.mcp.tools[0].access;
  await load("#open-plan", legacy);
  for (let n = 0; n < 2; n++) {
    await page.check(actor("person"));
    await page.check(role("member"));
    await page.check(scope("context:read"));
    await page.click("#review-apply");
  }
  await page.click("#review-pilot summary");
  assert.equal(await page.inputValue("#pilot-ticket"), "fixed-single-use");
  const options = page.locator("#pilot-options input");
  assert.equal(await options.count(), 2);
  await options.first().check();
  await options.last().check();
  assert.equal(await enabled("#pilot-check"), false);
  await options.last().uncheck();
  await load("#pilot-check", list);
  assert.equal(await page.isVisible("#review-exports"), false);
  assert.match(await page.textContent("#review-result"), /Pilot checks failed/);
  await load("#pilot-check", list.tools.slice(0, 1));
  const reviewed = await read("#review-candidate");
  assert.equal(reviewed.value.mcp.tools.length, 1);
  assert.equal(reviewed.value.mcp.tools[0].name, legacy.mcp.tools[0].name);
  assert.deepEqual(reviewed.value.extension, source.extension);
  assert.doesNotMatch(await page.innerText("body"), /fixture-private-sentinel/);
  await page.click("#review-undo");
  assert.equal(await page.isVisible("#review-exports"), false);
  assert.equal(await page.locator("#pilot-options input:checked").count(), 0);
  await read("#review-download");
  await page.click("#review-close");
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
}

async function visitToolkit(t, act, deadline = 45_000) {
  const { launch } = await import("../../../packages/benchmark/src/browser/playwright.ts");
  const fixture = "https://fixture.example.org/toolkit.html";
  const html = await consoleHtml(config);
  const engine = await launch();
  assert.ok(engine, "Chromium and Playwright are required for browser checks");
  t.after(() => engine.close());
  const evidence = process.env.MCP_CONSOLE_PROOFS;
  const run = async (width, colorScheme, screen) => {
    const context = await engine.newContext({ offline: true, colorScheme, acceptDownloads: true, serviceWorkers: "block",
      viewport: { width, height: width === 390 ? 844 : 900 } });
    screen.after(() => context.close());
    const page = await context.newPage();
    const failures = [];
    await context.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", event => console.error("Blocked by CSP", event.violatedDirective));
    });
    page.setDefaultTimeout(8_000);
    page.on("pageerror", err => failures.push(err.message));
    page.on("console", msg => { if (msg.type() === "error") failures.push(msg.text().slice(0, 250)); });
    // No listener or network. Serve only the synthetic document directly
    // from memory, in a secure context for Web Crypto.
    await context.route("**/*", async route => {
      if (route.request().url() === fixture && route.request().isNavigationRequest()) {
        return route.fulfill({ status: 200, body: html, contentType: "text/html; charset=utf-8" });
      }
      failures.push("Unexpected network request");
      await route.abort();
    });
    await page.goto(fixture);
    assert.deepEqual(failures, []);
    const view = async name => {
      if (evidence) await page.screenshot({ path: join(evidence, name + "-" + width + "-" + colorScheme + ".png") });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    };
    await act({ page, view, colorScheme });
    assert.deepEqual(failures, []);
  };
  for (const [width, scheme] of [[1440, "light"], [390, "dark"], [1440, "dark"], [390, "light"]]) {
    // Give each end-to-end scenario its own failure report and deadline.
    // Individual actions still time out in eight seconds.
    await t.test(width + "px " + scheme, { timeout: deadline }, screen => run(width, scheme, screen));
  }
}

test("a private argument template stays separate from the downloaded read list and is cleared on selection changes", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  await visitToolkit(t, async ({ page, view }) => {
    await page.click("a[href='#tools']");
    await page.click("#read-builder > summary");
    await page.selectOption("#read-app", "Drive");
    const pick = tool => page.locator('#read-options input[value="' + tool + '"]');
    await pick("drive_get_file").check();
    await page.click("#read-arguments summary");
    const text = page.locator("#read-argument-json");
    await page.waitForFunction(() => document.querySelector("#read-argument-json").value.includes("null"));
    assert.deepEqual(JSON.parse(await text.inputValue()), { drive_get_file: null });
    assert.ok(await page.isDisabled("#argument-select"));
    for (const wrong of [{}, { drive_get_file: { secret: "test" } }, { drive_list_files: {} }]) {
      await text.fill(JSON.stringify(wrong));
      assert.ok(await page.isDisabled("#argument-select"));
    }
    const intent = { drive_get_file: { file: "private-id" } };
    await text.fill(JSON.stringify(intent, null, 2));
    await page.click("#argument-select");
    assert.equal(await text.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), JSON.stringify(intent));
    await view("arguments");
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#read-save")]);
    assert.equal(await readFile(await file.path(), "utf8"), "admetos.read-list/v1 person\ndrive_get_file drive:read\n");
    await page.click("#read-arguments summary");
    await page.waitForFunction(() => !document.querySelector("#read-argument-json").value);
    await page.click("#read-arguments summary");
    await text.fill(JSON.stringify(intent));
    await pick("drive_list_files").check();
    assert.equal(await text.inputValue(), "");
    await page.selectOption("#read-person", "agent");
    await page.selectOption("#read-app", "Drive");
    await pick("drive_list_files").check();
    assert.ok(await page.isHidden("#read-arguments"));
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  });
});

test("a single private receipt can be checked against the audit and a separate grouped selection", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  const buffer = Buffer.from(JSON.stringify({
    boundary: { apps: [{ app: "drive", binding: "sha256:" + "e".repeat(64), scopes: ["drive:read"], tools: ["list_files"] }],
      graph: false, mode: "custom", readGrantLimit: 3, version: 1 },
    format: "admetos.mcp.selection/v1", nonce: "00000000-0000-4000-8000-000000000001",
    organizationId: "private-org", revision: 1, target: ["key", "private-id", "private-key"], updatedAt: 1800000000000,
  }));
  const input = { buffer, name: "review.json", mimeType: "application/json" };
  const fingerprint = "sha256:" + digest(buffer);
  const list = "admetos.read-list/v1 person\ndrive_list_files drive:read\n";
  const fixedReadListDigest = "sha256:" + digest(JSON.stringify([
    "admetos.fixed-read-list/v1", "private-org", "private-id", "private-key", list,
  ]));
  const exact = { ...input, buffer: Buffer.from(buffer.toString().replace('"graph":false',
    '"expiresAt":1800000900,"fixedReadListDigest":"' + fixedReadListDigest + '","graph":false')) };
  const privateInputs = { space: "private-space" };
  const nonce = "49710a84-c57e-45cd-8882-fc8c66b55610";
  const slot = "sha256:" + digest(JSON.stringify(["admetos.fixed-read-input/v1", nonce, "drive", "list_files", privateInputs]));
  const restricted = { ...input, buffer: Buffer.from(exact.buffer.toString().replace('"fixedReadListDigest":',
    '"fixedReadInputs":' + JSON.stringify({ hashes: [slot], nonce, v: 1 }) + ',"fixedReadListDigest":')) };
  await visitToolkit(t, async ({ page, view }) => {
    const submit = async state => {
      await page.click("#check-saved");
      await page.waitForFunction(want => document.querySelector("#check-saved-status").dataset.result === want, state);
    };
    const cleared = async () => {
      await page.waitForFunction(() => !document.querySelector("#saved-receipt").files.length);
      for (const id of ["saved-digest", "check-grants", "check-read-list", "check-inputs"]) assert.equal(await page.inputValue("#" + id), "");
      assert.equal(await page.textContent("#check-saved-details"), "");
      assert.equal(await page.textContent("#check-saved-status"), "");
      assert.ok(await page.isDisabled("#check-saved"));
    };
    await page.click("a[href='#tools']");
    await page.click("#receipt-check summary");
    await cleared();
    await page.setInputFiles("#saved-receipt", input);
    await page.fill("#saved-digest", "sha256:" + "a".repeat(64));
    await submit("failed");
    assert.ok(await page.isHidden("#check-saved-details"));
    await page.fill("#saved-digest", fingerprint);
    await submit("verified");
    assert.match(await page.textContent("#check-saved-status"), /supplied fingerprint/);
    const paused = { ...input, buffer: pausedWithApproval(buffer) };
    await page.setInputFiles("#saved-receipt", paused);
    await page.fill("#saved-digest", "sha256:" + digest(paused.buffer));
    await submit("verified");
    assert.match(await page.textContent("#check-saved-details"), /A pause blocks new product and graph access/);
    assert.match(await page.textContent("#check-saved-details"), /Changes require a matching preview/);
    assert.match(await page.textContent("#check-saved-details"), /3 people including 1 admin/);
    assert.match(await page.textContent("#check-saved-details"), /Change input limits1/);
    assert.doesNotMatch(await page.textContent("#check-saved-details"), /hidden\.example|private-app|private_tool/);
    await page.setInputFiles("#saved-receipt", input);
    await page.fill("#saved-digest", fingerprint);
    await page.selectOption("#check-kind", "key");
    assert.ok(await page.isDisabled("#check-saved"));
    assert.ok(await page.isHidden("#check-saved-details"));
    await page.fill("#check-read-list", list);
    await page.fill("#check-grants", "none");
    await submit("failed");
    assert.match(await page.textContent("#check-saved-status"), /limit differs/);
    await page.fill("#check-grants", "03");
    await submit("failed");
    await page.fill("#check-grants", "3");
    await submit("failed");
    assert.match(await page.textContent("#check-saved-status"), /lacks the per-tool/);
    await page.selectOption("#check-kind", "grouped-key");
    await page.fill("#check-read-list", list);
    await page.fill("#check-grants", "3");
    await submit("verified");
    assert.match(await page.textContent("#check-saved-status"), /grouped read selection/);
    await page.selectOption("#check-kind", "key");
    await page.setInputFiles("#saved-receipt", exact);
    await page.fill("#saved-digest", "sha256:" + digest(exact.buffer));
    await page.fill("#check-read-list", list);
    await page.fill("#check-grants", "3");
    await submit("verified");
    assert.match(await page.textContent("#check-saved-status"), /exact reads/);
    const result = await page.textContent("#check-saved-details");
    assert.match(result, /Lifetime read grants3/);
    assert.doesNotMatch(result, /private-|list_files|sha256:|drive:read|review\.json/);
    await page.locator("#check-saved-status").scrollIntoViewIfNeeded();
    await view("receipt-check");
    await page.fill("#check-read-list", list.replace("files", "trash"));
    assert.equal(await page.textContent("#check-saved-details"), "");
    await submit("failed");
    assert.match(await page.textContent("#check-saved-status"), /selection differs/);
    await page.setInputFiles("#saved-receipt", restricted);
    await page.fill("#saved-digest", "sha256:" + digest(restricted.buffer));
    await page.fill("#check-read-list", list);
    await submit("failed");
    assert.match(await page.textContent("#check-saved-status"), /restricts arguments/);
    await page.fill("#check-inputs", '{"drive_list_files":{}}');
    await submit("failed");
    assert.match(await page.textContent("#check-saved-status"), /arguments differ/);
    await page.fill("#check-inputs", JSON.stringify({ drive_list_files: privateInputs }));
    await submit("verified");
    assert.match(await page.textContent("#check-saved-status"), /exact reads, arguments/);
    const perTool = { ...restricted, buffer: Buffer.from(restricted.buffer.toString()
      .replace('"readGrantLimit":3', '"oncePerTool":true,"readGrantLimit":1')) };
    await page.setInputFiles("#saved-receipt", perTool);
    await page.fill("#saved-digest", "sha256:" + digest(perTool.buffer));
    await page.fill("#check-grants", "1");
    await submit("failed");
    assert.match(await page.textContent("#check-saved-status"), /ticket rule differs/);
    await page.selectOption("#check-kind", "once-key");
    assert.equal(await page.inputValue("#check-inputs"), "");
    await page.fill("#check-read-list", list);
    await page.fill("#check-grants", "1");
    assert.ok(await page.isDisabled("#check-saved"));
    await page.fill("#check-inputs", JSON.stringify({ drive_list_files: privateInputs }));
    await submit("verified");
    assert.match(await page.textContent("#check-saved-details"), /One per selected tool/);
    assert.doesNotMatch(await page.textContent("#check-saved-details"), /private-|list_files|sha256:|drive:read|review\.json/);
    await page.selectOption("#check-kind", "client");
    assert.equal(await page.inputValue("#check-inputs"), "");
    assert.ok(await page.isHidden("#check-inputs"));
    assert.ok(await page.isHidden("#check-grants"));
    await page.fill("#check-read-list", list);
    await submit("failed");
    assert.match(await page.textContent("#check-saved-status"), /another kind/);
    await page.selectOption("#check-kind", "task");
    await page.fill("#check-read-list", list);
    assert.ok(await page.isDisabled("#check-saved"));
    assert.ok(await page.isHidden("#check-grants"));
    await page.fill("#check-inputs", JSON.stringify({ drive_list_files: privateInputs }));
    await submit("failed"); // An equally restricted key is the wrong document.
    const task = { ...input, buffer: Buffer.from(JSON.stringify({
      approval: {
        boundary: { apps: JSON.parse(buffer).boundary.apps, expiresAt: 1800000900, graph: false, mode: "custom", version: 1 },
        tickets: { inputs: { hashes: [slot], nonce, v: 1 }, readListDigest: "sha256:" + digest(JSON.stringify([
          "admetos.oauth-read-list/v1", "private-org", "private-id", "private-client", nonce, list,
        ])), v: 1 },
      },
      approvedAt: 1800000000000, format: "admetos.oauth-tickets/v1", nonce: "00000000-0000-4000-8000-000000000001",
      organizationId: "private-org", target: ["client", "private-id", "private-client"],
    })) };
    await page.setInputFiles("#saved-receipt", task);
    await page.fill("#saved-digest", "sha256:" + digest(task.buffer));
    await submit("verified");
    assert.match(await page.textContent("#check-saved-status"), /Task fingerprint, exact reads and arguments match/);
    const summary = await page.textContent("#check-saved-details");
    assert.match(summary, /One per selected tool/);
    assert.doesNotMatch(summary, /private-|list_files|sha256:|drive:read|review\.json|undefined/);
    await page.locator("#check-saved-status").scrollIntoViewIfNeeded();
    await view("receipt-task");
    await page.fill("#check-inputs", '{"drive_list_files":{}}');
    await submit("failed");
    assert.match(await page.textContent("#check-saved-status"), /arguments differ/);
    await page.click("#receipt-check summary");
    await cleared();
    await page.click("#receipt-check summary");
    await page.setInputFiles("#saved-receipt", input);
    await page.fill("#saved-digest", fingerprint);
    // Discard late reads, even if a user clears the file mid-check.
    await page.evaluate(async () => {
      const blob = document.querySelector("#saved-receipt").files[0];
      const bytes = await blob.arrayBuffer();
      let finish;
      blob.arrayBuffer = () => new Promise(resolve => { finish = resolve; });
      document.querySelector("#check-saved").click();
      document.querySelector("#clear-saved").click();
      finish(bytes);
    });
    await cleared();
    await page.setInputFiles("#saved-receipt", input);
    await page.fill("#saved-digest", fingerprint);
    await page.click("nav a:first-child");
    await cleared();
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  });
});

test("an offline operator can build a ZIP and inspect the catalog on a phone and desktop", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  await visitToolkit(t, async ({ page, view }) => {
    assert.ok(await page.isDisabled("#download"));
    await page.fill("#workspace", "acme/other");
    assert.ok(await page.isDisabled("#download"));
    await page.fill("#workspace", "acme");
    await page.selectOption("#client", "chatgpt");
    assert.equal(await page.textContent("#endpoint"), config.base + "/acme");
    await view("package");
    await page.click("#product-guides summary");
    assert.equal(await page.locator("#guide-choices input").count(), registry.products.length);
    assert.equal(await page.locator("#guide-choices input:checked").count(), 0);
    await page.check("#guide-choices input[value=research]");
    await page.check("#guide-choices input[value=drive]");
    assert.match(await page.textContent("#guide-total"), /2 selected/);
    await view("product-guides");
    await page.click("#product-guides summary");
    await page.check("input[value=all]");
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#download")]);
    const bytes = await readFile(await download.path());
    assert.ok(download.suggestedFilename().includes("-guides-" + digest(bytes).slice(0, 12)));
    await checkZip(bytes, await render({ ...config, workspace: "acme", surface: "all", product: ["drive", "research"] }), "chatgpt");
    assert.ok((await page.textContent("#receipt")).includes(digest(bytes)));
    await page.click("#check-package summary");
    const verify = async (buffer, expected) => {
      const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.click("#package-verify")]);
      await picker.setFiles({ name: "private-fixture.zip", mimeType: "application/zip", buffer });
      await page.waitForFunction(state => document.querySelector("#package-match").dataset.result === state, expected);
      assert.equal(await page.inputValue("#package-input"), "");
      assert.doesNotMatch(await page.textContent("#package-match"), /private-fixture/);
    };
    await verify(bytes, "matched");
    assert.ok((await page.textContent("#package-match")).includes(digest(bytes)));
    await view("verified");
    const changed = Buffer.from(bytes);
    changed[13] ^= 1;
    await verify(changed, "failed");
    await verify(Buffer.from("other"), "failed");
    await page.fill("#workspace", "other");
    assert.equal(await page.textContent("#package-match"), "");
    await verify(bytes, "failed");
    await page.fill("#workspace", "acme");
    await page.click("#product-guides summary");
    await page.click("#guide-reset");
    assert.equal(await page.locator("#guide-choices input:checked").count(), 0);
    assert.equal(await page.textContent("#package-match"), "");
    await verify(bytes, "failed");
    await page.click("a[href='#tools']");
    await page.fill("#term", "drive:read");
    await page.selectOption("#effect", "read");
    assert.ok((await page.locator("#inventory code").allTextContents()).includes("drive_list_files"));
    await page.click("#inventory details:first-child summary");
    await view("tools");
    await page.click("#clear");
    await page.selectOption("#app", "Billing");
    for (const role of ["member", "admin", "owner"]) {
      await page.selectOption("#actor", role);
      assert.equal(await page.locator("#inventory code").count(), role === "member" ? 0 : 2);
    }
    await page.selectOption("#actor", "agent");
    assert.equal(await page.locator("#inventory code").count(), 0);
    await readList(page, view);
    await compareReceipts(page, view);
  }, 180_000); // Package, inventory, every role × workflow, read plan and receipt checks in one tab.
});

test("an offline operator can review an app and plan rollout on a phone and desktop", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  await visitToolkit(t, async ({ page, view, colorScheme }) => {
    await review(page, view, colorScheme === "light");
    await page.click("a[href='#decisions']");
    for (const [query, expected] of [["d1", "D01"], ["D01", "D01"], ["D210", "D210"], [" d021 ", "D21"], ["d245", "D245"]]) {
      await page.fill("#query", query);
      assert.deepEqual(await page.locator("#choices code").allTextContents(), [expected]);
    }
    await page.fill("#query", "D21");
    assert.equal(await page.locator("#choices summary").count(), 1);
    await page.click("#choices summary");
    const idLines = await page.locator("#choices code").first().evaluate(el =>
      el.offsetHeight / Number.parseFloat(getComputedStyle(el).lineHeight));
    assert.ok(idLines < 1.5, "Each decision number should fit on one line");
    await view("decisions");
    await page.click("a[href='#rollout']");
    await page.locator("#checks input").first().check();
    assert.match(await page.textContent("#progress"), /^1 of /);
    await view("rollout");
    await health(page, view, colorScheme === "light");
    await page.reload();
    assert.match(await page.textContent("#progress"), /^0 of /);
  }, 180_000); // Review, decision search, rollout, health and reload with the original page state.
});

test("the decision browser covers the entire map and bounds visible rows and private state", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  const { decisions } = await consoleData(config);
  const ids = rows => rows.map(d => d.id);
  await visitToolkit(t, async ({ page, view }) => {
    const visible = () => page.locator("#choices code").allTextContents();
    assert.deepEqual(await visible(), []);
    assert.equal(await page.locator("#inventory summary").count(), 0);
    await page.click("a[href='#decisions']");
    await page.waitForSelector("#choices summary");
    const pages = await page.locator("#decision-page option").count();
    assert.equal(pages, Math.ceil(decisions.length / 24));
    assert.deepEqual(await visible(), ids(decisions.slice(0, 24)));
    assert.equal(await page.isDisabled("#decision-prev"), true);
    await view("decision-list");
    await page.click("#decision-next");
    assert.deepEqual(await visible(), ids(decisions.slice(24, 48)));
    await page.click("#decision-prev");
    await page.click("#decision-more");
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector("#choices summary")), true);
    await page.click("#choices summary");
    await page.click("a[href='#tools']");
    await page.click("a[href='#decisions']");
    await page.waitForSelector("#choices details[open]");
    assert.deepEqual(await visible(), ids(decisions.slice(24, 48)));
    const collect = () => page.evaluate(() => {
      const picker = document.getElementById("decision-page");
      return Array.from(picker.options, (_, i) => {
        picker.selectedIndex = i;
        picker.dispatchEvent(new Event("change", { bubbles: true }));
        const rows = document.querySelectorAll("#choices code");
        if (rows.length < 1 || rows.length > 24) throw Error("Page outside the declared bounds");
        return Array.from(rows, el => el.textContent);
      }).flat();
    });
    assert.deepEqual(await collect(), ids(decisions));
    assert.ok(await page.isDisabled("#decision-next"));
    assert.ok(await page.isHidden("#decision-more"));
    await page.click("#decision-filter");
    assert.ok(await page.evaluate(() => document.activeElement.id === "query"));
    await page.fill("#query", "  ApproVal ");
    assert.equal(await page.inputValue("#decision-page"), "0");
    assert.deepEqual(await collect(), ids(decisions.filter(d => Object.values(d).join(" ").toLowerCase().includes("approval"))));
    await page.fill("#query", "no-such-match-657");
    assert.ok(await page.isHidden("#decision-pages"));
    assert.ok(await page.isHidden("#decision-foot"));
    assert.deepEqual(await visible(), []);
    assert.match(await page.textContent("#records"), /^0 decisions$/);
    await page.click("#clear-decisions");
    const tail = decisions.at(-1);
    for (const term of ["D1", "D01", "d0001", "D0", "D" + (decisions.length + 1)]) {
      await page.fill("#query", term);
      assert.deepEqual(await visible(), Number(term.slice(1)) === 1 ? ["D01"] : []);
    }
    await page.click("#clear-decisions");
    await page.selectOption("#decision-page", String(pages - 1));
    assert.deepEqual(await visible(), ids(decisions.slice(24 * (pages - 1))));
    await page.selectOption("#area", tail.adr);
    assert.deepEqual(await collect(), ids(decisions.filter(d => d.adr === tail.adr)));
    await page.fill("#query", "d000" + tail.id.slice(1));
    assert.deepEqual(await visible(), [tail.id]);
    await page.fill("#query", "D1");
    assert.deepEqual(await visible(), []);
    assert.equal(await page.evaluate(() => location.hash), "#decisions");
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    await page.click("#clear-decisions");
    assert.deepEqual(await visible(), ids(decisions.slice(0, 24)));
  });
});

test("agent and workspace receipts check the combined and local requirements offline", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  const list = "admetos.read-list/v1 agent\ndrive_list_files drive:read\n";
  const make = (revision, agentReads, workspace = false) => {
    const apps = [{ app: "drive", binding: "sha256:" + "e".repeat(64), scopes: ["drive:read"], tools: ["list_files"] }];
    const boundary = workspace ? { apps, clients: { agentReads, agents: true, approved: [], keys: true, oauth: "all", specialists: true },
      graph: false, mode: "custom", version: 1 } : { agentReads, apps, graph: false, mode: "custom", version: 1 };
    const buffer = Buffer.from(JSON.stringify({
      boundary, format: "admetos.mcp.selection/v1", nonce: "00000000-0000-4000-8000-00000000000" + revision,
      organizationId: "private-org", revision, target: workspace ? ["workspace"] : ["agent", "agt_private_identity"],
      updatedAt: 1800000000000,
    }));
    return { buffer, name: workspace ? "workspace.json" : "agent.json", mimeType: "application/json" };
  };
  const agent = make(1, "fixed"), workspace = make(2, "once", true);
  const sha = file => "sha256:" + digest(file.buffer);
  await visitToolkit(t, async ({ page, view }) => {
    await page.click("a[href='#tools']");
    await page.click("#receipt-check summary");
    const submit = async expected => {
      await page.click("#check-saved");
      await page.waitForFunction(want => document.querySelector("#check-saved-status").dataset.result === want, expected);
      return page.textContent("#check-saved-status");
    };
    await page.setInputFiles("#saved-receipt", agent);
    await page.fill("#saved-digest", sha(agent));
    await page.selectOption("#check-kind", "agent");
    await page.fill("#check-read-list", list);
    await page.selectOption("#check-local", "once");
    assert.match(await submit("failed"), /saved rule on this agent differs/);
    await page.selectOption("#check-local", "fixed");
    await submit("verified");
    assert.match(await page.textContent("#check-saved-details"), /Agent credentialsExact inputs/);
    await page.selectOption("#check-kind", "pair");
    assert.equal(await page.inputValue("#check-read-list"), "");
    assert.equal(await page.inputValue("#check-local"), "");
    assert.ok(await page.isDisabled("#check-saved"));
    await page.setInputFiles("#check-workspace", workspace);
    await page.fill("#check-workspace-digest", sha(agent));
    assert.ok(await page.isDisabled("#check-saved"));
    await page.selectOption("#check-rule", "fixed");
    assert.match(await submit("failed"), /workspace receipt/);
    await page.fill("#check-workspace-digest", sha(workspace));
    assert.match(await submit("failed"), /expected combined rule/);
    await page.selectOption("#check-rule", "once");
    assert.match(await submit("verified"), /combined rule match/);
    await page.fill("#check-read-list", list);
    assert.ok(await page.isHidden("#check-saved-details"));
    assert.match(await submit("verified"), /combined rule and grouped reads match/);
    const details = await page.textContent("#check-saved-details");
    assert.match(details, /Combined ruleOne ticket per tool/);
    assert.match(details, /Agent · revision 1Exact inputs/);
    assert.match(details, /Workspace · revision 2One ticket per tool/);
    assert.match(details, /different times/);
    assert.doesNotMatch(details, /private|agt_|sha256:|drive|\.json/);
    await page.locator("#check-saved-details").scrollIntoViewIfNeeded();
    await view("agent-rules");
    // An old asynchronous pair must never be shown for a new rule.
    await page.evaluate(async () => {
      const f = document.querySelector("#check-workspace").files[0];
      const b = await f.arrayBuffer();
      let finish;
      f.arrayBuffer = () => new Promise(resolve => { finish = resolve; });
      document.querySelector("#check-saved").click();
      document.querySelector("#clear-saved").click();
      finish(b);
    });
    await page.waitForFunction(() => !document.querySelector("#check-workspace").files.length);
    for (const id of ["check-workspace-digest", "saved-digest", "check-rule", "check-local", "check-read-list"]) {
      assert.equal(await page.inputValue("#" + id), "");
    }
    assert.equal(await page.textContent("#check-saved-details"), "");
    assert.ok(await page.isDisabled("#check-saved"));
    await page.click("#receipt-check summary");
    await page.click("#receipts summary");
    const relaxed = make(3, "selected");
    for (const [where, f] of [["before", agent], ["after", relaxed]]) {
      await page.setInputFiles("#receipt-" + where, f);
      await page.fill("#digest-" + where, sha(f));
    }
    await page.click("#compare-files");
    await page.waitForFunction(() => document.querySelector("#comparison-status").dataset.result === "verified");
    assert.match(await page.textContent("#comparison-details"), /Exact inputs → Selected reads/);
    assert.match(await page.textContent("#comparison-details"), /accepts more agent credential types/);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  });
});

test("a private receipt must match the original choice to require all tickets together", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  const list = "admetos.read-list/v1 person\ndrive_get_file drive:read\ndrive_list_files drive:read\n";
  const args = { drive_get_file: { file: "private-name" }, drive_list_files: {} };
  const nonce = "49710a84-c57e-45cd-8882-fc8c66b55610";
  const sums = values => "sha256:" + digest(JSON.stringify(values));
  const hashes = Object.entries(args).map(([name, value]) =>
    sums(["admetos.fixed-read-input/v1", nonce, "drive", name.slice(6), value]));
  const inputs = { hashes, issueTogether: true, nonce, v: 1 };
  const boundary = {
    apps: [{ app: "drive", binding: "sha256:" + "e".repeat(64), scopes: ["drive:read"], tools: ["get_file", "list_files"] }],
    expiresAt: 1800000900, graph: false, mode: "custom", version: 1,
  };
  const outer = { nonce: "00000000-0000-4000-8000-000000000001", organizationId: "private-org" };
  const key = {
    boundary: { apps: boundary.apps, expiresAt: boundary.expiresAt, fixedReadInputs: inputs,
      fixedReadListDigest: sums(["admetos.fixed-read-list/v1", "private-org", "private-id", "private-key", list]),
      graph: false, mode: "custom", oncePerTool: true, readGrantLimit: 2, version: 1 },
    format: "admetos.mcp.selection/v1", ...outer, revision: 1, target: ["key", "private-id", "private-key"], updatedAt: 1800000000000,
  };
  const task = {
    approval: { boundary, tickets: { inputs, readListDigest: sums([
      "admetos.oauth-read-list/v1", "private-org", "private-id", "private-client", nonce, list,
    ]), v: 1 } },
    approvedAt: 1800000000000, format: "admetos.oauth-tickets/v1", ...outer, target: ["client", "private-id", "private-client"],
  };
  await visitToolkit(t, async ({ page, view }) => {
    await page.click("a[href='#tools']");
    await page.click("#receipt-check summary");
    for (const [doc, regular, required] of [[key, "once-key", "together-key"], [task, "task", "together-task"]]) {
      const buffer = Buffer.from(JSON.stringify(doc));
      await page.setInputFiles("#saved-receipt", { buffer, name: "private-receipt.json", mimeType: "application/json" });
      await page.fill("#saved-digest", "sha256:" + digest(buffer));
      for (const option of [regular, required]) {
        await page.selectOption("#check-kind", option);
        assert.equal(await page.inputValue("#check-inputs"), "");
        await page.fill("#check-read-list", list);
        if (doc === key) await page.fill("#check-grants", "2");
        await page.fill("#check-inputs", JSON.stringify(args));
        await page.click("#check-saved");
        await page.waitForFunction(() => document.querySelector("#check-saved-status").dataset.result);
        const status = await page.textContent("#check-saved-status");
        const summary = await page.textContent("#check-saved-details");
        if (option === regular) assert.match(status, /required group differs/);
        else assert.match(summary, /All required together/);
        assert.doesNotMatch(status + summary, /private-|get_file|list_files|sha256:|drive:read|undefined/);
      }
      await page.locator("#check-saved-status").scrollIntoViewIfNeeded();
      await view("receipt-" + required);
    }
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  });
});
test("an offline private guide selection requires the independent pin and the same destination throughout", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  const source = await mkdtemp(join(tmpdir(), "admetos-guide-ui-"));
  t.after(() => rm(source, { recursive:true, force:true }));
  const data = JSON.stringify(privateExample("notes")) + "\n";
  await writeFile(join(source, "notes.guide.json"), data);
  const options = { ...config, workspace:"acme", surface:"core", source, guide:["notes=sha256:" + digest(data)] };
  const { bytes, expected } = await collectPrivate(options);
  const guides = join(source, "selected.json");
  await writeFile(guides, bytes);
  const settings = { ...options, guides, "expect-guides":expected, product:["drive"] };
  const rendered = await render(settings);

  await visitToolkit(t, async ({ page, view }) => {
    const disabled = async value => {
      assert.equal(await page.isDisabled("#download"), value);
      assert.equal(await page.isDisabled("#package-verify"), value);
    };
    const pick = async buffer => {
      const [dialog] = await Promise.all([page.waitForEvent("filechooser"), page.click("#private-pick")]);
      await dialog.setFiles({ name:"private-name.json", mimeType:"application/json", buffer });
      assert.equal(await page.inputValue("#private-input"), "");
      await disabled(true);
    };
    const check = async expected => {
      await page.click("#private-check");
      await page.waitForFunction(result => document.getElementById("private-status").dataset.result === result, expected);
      await disabled(expected !== "matched");
    };
    await page.fill("#workspace", "acme");
    await page.selectOption("#client", "chatgpt");
    await page.click("#private-guides summary");
    await disabled(false);
    await pick(Buffer.alloc(512 * 1024 + 1));
    assert.match(await page.textContent("#private-status"), /512/);
    await pick(bytes);
    await page.fill("#private-pin", "sha256:" + digest("other"));
    await check("failed");
    await page.fill("#private-pin", expected);
    await check("matched");
    assert.match(await page.textContent("#private-status"), /notes/);
    assert.doesNotMatch(await page.textContent("#packages"), /private-name|Café|One authorized record/);
    await page.locator("#private-guides").evaluate(d => d.scrollIntoView({block:"center"}));
    assert(await page.locator("#private-pin").evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight));
    await view("private-guides");
    await page.check("input[value=all]");
    await disabled(true);
    await check("failed");
    await page.check("input[value=core]");
    await disabled(true);
    await page.fill("#workspace", "other");
    await check("failed");
    await page.fill("#workspace", "acme");
    await check("matched");
    await page.click("#product-guides summary");
    await page.check("#guide-choices input[value=drive]");
    await disabled(false);
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#download")]);
    const archive = await readFile(await download.path());
    assert(download.suggestedFilename().includes("-guides-" + digest(archive).slice(0, 12)));
    await checkZip(archive, rendered, "chatgpt");
    const verify = async result => {
      await page.setInputFiles("#package-input", { name:"archive.zip", mimeType:"application/zip", buffer:archive });
      await page.waitForFunction(value => document.querySelector("#package-match").dataset.result === value, result);
    };
    await page.click("#check-package summary");
    await verify("matched");
    await page.fill("#private-pin", "");
    await disabled(true);
    assert.equal(await page.textContent("#package-match"), "");
    await page.fill("#private-pin", expected);
    await check("matched");

    // A late File promise cannot re-enable a selection changed mid-check.
    await pick(bytes);
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function() {
        File.prototype.arrayBuffer = read;
        await new Promise(done => { window.finishFile = done; });
        return read.call(this);
      };
    });
    await page.click("#private-check");
    await page.fill("#workspace", "changed");
    await page.evaluate(() => window.finishFile());
    await disabled(true);
    await page.fill("#workspace", "acme");
    await disabled(true);
    await check("matched");
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.equal(await page.inputValue("#private-pin"), "");
    await disabled(true);
    await page.click("#private-clear");
    await disabled(false);
    await verify("failed");
  });
});

test("personal tickets clear prior guide choices and download only the selected host profile", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  const source = await mkdtemp(join(tmpdir(), "ticketed-console-"));
  t.after(() => rm(source, { force: true, recursive: true }));
  const text = JSON.stringify(privateExample("notes")) + "\n";
  await writeFile(join(source, "notes.guide.json"), text);
  const options = { ...config, workspace: "acme", surface: "core" };
  const privateSet = await collectPrivate({ ...options, source, guide: ["notes=sha256:" + digest(text)] });
  const ticketed = { ...options, profile: "ticketed" };
  const canonical = await render(ticketed);
  const out = join(source, "kit");
  const archives = join(source, "zip");
  await build({ ...ticketed, out });
  const packed = spawnSync("python3", ["-B", fileURLToPath(new URL("../pack.py", import.meta.url)), out, archives, "--kit"]);
  assert.equal(packed.status, 0, packed.stderr.toString());

  await visitToolkit(t, async ({ page, view }) => {
    const select = value => page.check('input[name=surface][value="' + value + '"]');
    const wait = id => page.waitForFunction(id => document.getElementById(id).dataset.result === "matched", id);
    const pauseFile = () => page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function() {
        File.prototype.arrayBuffer = read;
        await new Promise(done => { window.finishFile = done; });
        return read.call(this);
      };
    });
    const choosePrivate = async () => {
      await page.setInputFiles("#private-input", { name: "local.json", mimeType: "application/json", buffer: privateSet.bytes });
      await page.fill("#private-pin", privateSet.expected);
      await page.click("#private-check");
    };
    await page.fill("#workspace", "acme");
    await page.click("#product-guides summary");
    await page.check("#guide-choices input[value=drive]");
    await page.click("#private-guides summary");
    await choosePrivate();
    await wait("private-status");
    await select("ticketed");
    assert.equal(await page.isVisible("#private-guides"), false);
    assert.equal(await page.isVisible("#product-guides"), false);
    assert.equal(await page.isVisible("#ticket-requirements"), true);
    assert.equal(await page.isDisabled("#download"), false);
    assert.equal(await page.inputValue("#private-pin"), "");
    assert.equal(await page.locator("#guide-choices :checked").count(), 0);
    assert.equal(await page.textContent("#endpoint"), config.base + "/acme");
    assert.match(await page.textContent("#client-name"), /Admetos Tickets/);
    await page.evaluate(() => window.scrollTo(0, 0));
    await view("ticketed-packages");

    await select("core");
    assert.match(await page.textContent("#private-total"), /Optional/);
    await pauseFile();
    await choosePrivate();
    await select("ticketed");
    await page.evaluate(() => window.finishFile());
    await select("all");
    assert.equal(await page.inputValue("#private-pin"), "");
    assert.equal(await page.isVisible("#ticket-requirements"), false);
    assert.equal(await page.isDisabled("#download"), false);
    assert.match(await page.textContent("#endpoint"), /\/acme\/all$/);
    assert.match(await page.textContent("#private-total"), /Optional/);
    await select("ticketed");

    let last;
    for (const client of clients.keys()) {
      await page.selectOption("#client", client);
      const [download] = await Promise.all([page.waitForEvent("download"), page.click("#download")]);
      assert.equal(download.suggestedFilename(), "admetos-tickets-" + client + "-acme-core-" + version + ".zip");
      last = await readFile(await download.path());
      const canonicalZip = await readFile(join(archives, "admetos-tickets-" + client + "-" + version + ".zip"));
      assert.ok(last.equals(canonicalZip), client);
      await checkZip(last, canonical, client);
      assert.ok((await page.textContent("#receipt")).includes(digest(last)));
    }
    const compare = () => page.setInputFiles("#package-input", { name: "client.zip", mimeType: "application/zip", buffer: last });
    await page.click("#check-package summary");
    await compare();
    await wait("package-match");
    await pauseFile();
    await compare();
    await page.waitForFunction(() => document.getElementById("package-verify").disabled);
    await page.evaluate(() => {
      // Model a browser restoring prior form state mid-comparison.
      document.querySelector('input[name="surface"][value="core"]').checked = true;
      window.finishFile();
    });
    await page.waitForFunction(() => !document.getElementById("package-verify").disabled);
    assert.equal(await page.textContent("#package-match"), "");
    assert.doesNotMatch(await page.textContent("#client-name"), /Admetos Tickets/);
    await compare();
    await page.waitForFunction(() => document.getElementById("package-match").dataset.result === "failed");
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  });
});

test("private inputs clear on navigation even if the browser has already switched back", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  await visitToolkit(t, async ({ page }) => {
    await page.click('a[href="#tools"]');
    await page.waitForSelector("#tools");
    const documents = await page.evaluate(async () => {
      const link = hash => document.querySelector('nav a[href="#' + hash + '"]');
      const fields = ["read-argument-json", "saved-digest", "digest-before", "digest-after"].map(id => document.getElementById(id));
      for (const field of fields) field.value = "example";
      const active = link("tools");
      active.click();
      const other = link("decisions");
      // Dispatch a modified activation without actually opening another tab.
      const stop = event => event.preventDefault();
      window.addEventListener("click", stop, { once: true });
      other.dispatchEvent(new MouseEvent("click", { button: 0, ctrlKey: true, bubbles: true, cancelable: true }));
      const retained = fields.every(input => input.value === "example");
      const arrived = new Promise(resolve => window.addEventListener("hashchange", resolve, { once: true }));
      other.querySelector("span").click();
      const erased = fields.every(input => !input.value);
      await arrived;
      return { retained, erased };
    });
    assert.deepEqual(documents, { retained: true, erased: true });

    await page.click('a[href="#onboard"]');
    await page.click("#source-comparison > summary");
    for (const part of ["earlier", "later"]) {
      await page.fill("#" + part + "-pin", "sha256:" + "1".repeat(64));
      await page.setInputFiles("#" + part + "-manifest", {
        name: "manifest.json", mimeType: "application/json", buffer: Buffer.from("{}"),
      });
    }
    await page.evaluate(() => {
      const file = document.getElementById("earlier-manifest").files[0];
      const read = file.arrayBuffer.bind(file);
      file.arrayBuffer = () => new Promise(resolve => { window.finishComparison = () => resolve(read()); });
    });
    await page.click("#source-run");
    assert.ok(await page.isDisabled("#source-run"));
    await page.evaluate(async () => {
      // No clicks. The first queued hashchange must see that we left, even
      // though location.hash and the visible section are already back.
      const both = new Promise(resolve => window.addEventListener("hashchange", () => {
        window.addEventListener("hashchange", resolve, { once: true });
      }, { once: true }));
      location.hash = "#decisions";
      location.hash = "#onboard";
      await both;
      window.finishComparison();
      delete window.finishComparison;
    });
    for (const part of ["earlier", "later"]) {
      assert.equal(await page.inputValue("#" + part + "-pin"), "");
      assert.equal(await page.inputValue("#" + part + "-manifest"), "");
    }
    assert.equal(await page.locator("#source-comparison").evaluate(panel => panel.open), false);
    assert.ok(await page.isHidden("#source-report") && await page.isDisabled("#source-save"));
    assert.equal(await page.textContent("#source-status"), "");
  });
});

test("two pinned product revisions compare locally and open a fresh worksheet", {
  skip: process.env.MCP_BROWSER_TEST !== "1",
}, async t => {
  const source = JSON.parse(await readFile(new URL("../../../packages/conformance/test/fixtures/mcp-app.json", import.meta.url)));
  const before = { ...source, mcp: { url: source.mcp.url,
    tools: [{ name: "find", effect: "read" }, { name: "removed", effect: "write" }] } };
  const later = { ...before, publisher: { ...before.publisher, name: "Private source text" },
    auth: { ...before.auth, scopes: [...before.auth.scopes, "wallet:charge"], agents: undefined },
    mcp: { ...before.mcp, tools: [
      { name: "find", effect: "write", access: { principals: ["person"], scopes: ["context:read"] } },
      ...Array.from({ length: 23 }, (_, i) => ({ name: "list." + i, effect: "read" })),
    ] } };
  const root = await mkdtemp(join(tmpdir(), "source-comparison-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = (...args) => {
    const bin = fileURLToPath(new URL("../../../packages/conformance/workspace.mjs", import.meta.url));
    const p = spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: "utf8", timeout: 60000 });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  };
  for (const [file, value] of [["a", before], ["b", later]]) await writeFile(join(root, file), JSON.stringify(value));
  const a = cli("--plan-mcp", "a").source;
  const plan = cli("--plan-mcp", "b");
  const b = plan.source;
  cli("--compare-mcp-sources", "a", "--from", a, "--later", "b", "--to", b, "--out", "report.json");
  const report = await readFile(join(root, "report.json"));
  await visitToolkit(t, async ({ page, view }) => {
    const file = async (id, value) => page.setInputFiles("#" + id + "-manifest", {
      name: "manifest.json", mimeType: "application/json", buffer: Buffer.from(typeof value === "string" ? value : JSON.stringify(value)),
    });
    const compare = async expected => {
      await page.click("#source-run");
      await page.waitForSelector('#source-status[data-result="' + expected + '"]');
      assert.equal(await page.isVisible("#source-report"), expected === "verified");
    };
    await page.click('a[href="#onboard"]');
    await page.click("#source-comparison > summary");
    await file("earlier", before);
    await file("later", later);
    await page.fill("#earlier-pin", a);
    await page.fill("#later-pin", a);
    await compare("failed");
    await page.fill("#later-pin", b);
    await compare("verified");
    assert.match(await page.innerText("#source-summary"), /wallet:charge/);
    assert.match(await page.innerText("#source-summary"), /Agent scopes removed/);
    assert.ok(!(await page.innerText("#source-comparison")).includes("Private source text"));
    assert.equal(await page.locator("#source-rows li").count(), 20);
    assert.equal(await page.textContent("#source-page"), "1–20 of 25");
    await page.locator("#source-status").evaluate(e => e.scrollIntoView({ block: "start" }));
    await view("source-change");
    await page.click("#source-more");
    assert.equal(await page.locator("#source-rows li").count(), 5);
    assert.match(await page.textContent("#source-rows"), /removed/);
    await page.click("#source-back");
    await page.fill("#source-filter", "ACCESS");
    assert.equal(await page.locator("#source-rows li").count(), 1);
    assert.match(await page.textContent("#source-rows"), /findModified · read → write · access, effect/);
    await page.fill("#source-filter", "unused");
    assert.equal(await page.textContent("#source-page"), "No matching changes");
    await page.fill("#source-filter", "find");
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#source-save")]);
    assert.equal(download.suggestedFilename(), "notes.source-comparison.json");
    assert.ok(report.equals(await readFile(await download.path())));
    await page.fill("#earlier-pin", b);
    assert.equal(await page.textContent("#source-rows"), "");
    assert.ok(await page.isDisabled("#source-start") && await page.isDisabled("#source-save"));
    await file("earlier", later);
    await compare("verified");
    assert.equal(await page.isVisible("#source-tools"), false);
    assert.match(await page.textContent("#source-status"), /manifests match/);
    await file("earlier", JSON.stringify(later).replace('"id"', '"id":"old","id"'));
    assert.ok(await page.isHidden("#source-report"));
    await compare("failed");
    await page.click("#source-clear");
    assert.equal(await page.inputValue("#earlier-pin"), "");
    assert.equal(await page.inputValue("#later-manifest"), "");
    async function select() {
      await file("earlier", before);
      await file("later", later);
      await page.fill("#earlier-pin", a);
      await page.fill("#later-pin", b);
    }
    await select();
    // Hold the selected file open while a reviewer changes the source.
    await page.evaluate(() => {
      const current = document.getElementById("earlier-manifest").files[0];
      const original = current.arrayBuffer.bind(current);
      current.arrayBuffer = () => new Promise(resolve => {
        window.releaseRead = async () => { resolve(await original()); };
      });
    });
    await page.click("#source-run");
    assert.ok(await page.isDisabled("#source-run"));
    await page.fill("#earlier-pin", b);
    await page.evaluate(async () => { await window.releaseRead(); delete window.releaseRead; });
    await file("earlier", later);
    await compare("verified");
    assert.match(await page.textContent("#source-status"), /manifests match/);
    assert.ok(await page.isHidden("#source-tools"));
    await page.click('a[href="#decisions"]');
    assert.equal(await page.inputValue("#later-pin"), "");
    assert.equal(await page.inputValue("#later-manifest"), "");
    assert.equal(await page.textContent("#source-summary"), "");
    await page.click('a[href="#onboard"]');
    await page.click("#source-comparison > summary");
    await select();
    await compare("verified");
    await page.click("#source-start");
    await page.waitForSelector("#review-editor");
    assert.equal(await page.textContent("#review-digest"), b);
    assert.match(await page.textContent("#review-progress"), /1 of 24 answered/);
    assert.equal(await page.inputValue("#later-manifest"), "");
    assert.equal(await page.textContent("#source-summary"), "");
    assert.ok(await page.isHidden("#source-comparison"));
    await page.click("#review-close");
    assert.equal(await page.inputValue("#later-pin"), "");
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  });
});
