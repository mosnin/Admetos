import { test } from "node:test";
import { registry } from "../guide-registry.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const platform = fileURLToPath(new URL("../../../", import.meta.url));
const read = path => readFileSync(resolve(platform, path), "utf8");
const adrs = [
  "docs/adr/0079-global-mcp.md", "docs/adr/0080-mcp-authority.md",
  "docs/adr/0081-mcp-execution.md", "docs/adr/0082-mcp-federation.md", "docs/adr/0083-mcp-adoption.md",
  "docs/adr/0084-mcp-directory.md", "docs/adr/0085-mcp-expiry.md", "docs/adr/0086-mcp-reconciliation.md", "docs/adr/0087-mcp-key-metadata.md",
  "docs/adr/0088-mcp-connections.md",
  "docs/adr/0089-mcp-identities.md",
  "docs/adr/0090-mcp-teams.md",
  "docs/adr/0091-mcp-worksheets.md",
  "docs/adr/0092-mcp-product-discovery.md", "docs/adr/0093-mcp-links.md",
  "docs/adr/0094-mcp-discovery-memory.md",
  "docs/adr/0095-mcp-portability.md", "docs/adr/0096-mcp-listing-record.md",
  "docs/adr/0097-mcp-definitions.md", "docs/adr/0098-mcp-search-details.md",
  "docs/adr/0099-mcp-registration-read.md",
  "docs/adr/0100-mcp-client-admission.md",
  "docs/adr/0101-mcp-request-access.md",
  "docs/adr/0102-mcp-pilot.md",
  "docs/adr/0103-mcp-telemetry.md",
  "docs/adr/0104-mcp-reads.md",
  "docs/adr/0105-mcp-registry.md",
  "docs/adr/0106-mcp-key-selection.md",
  "docs/adr/0107-mcp-sparse.md",
  "docs/adr/0108-mcp-key-activity.md",
  "docs/adr/0109-mcp-read-list.md",
  "docs/adr/0110-mcp-runtime.md",
  "docs/adr/0111-mcp-authority-snapshot.md",
  "docs/adr/0112-mcp-package-verification.md",
  "docs/adr/0113-mcp-read-bindings.md",
  "docs/adr/0114-mcp-product-upgrades.md",
  "docs/adr/0115-mcp-declarations.md",
  "docs/adr/0116-mcp-exchange-snapshot.md",
  "docs/adr/0117-mcp-revision-receipts.md",
  "docs/adr/0118-mcp-native-pages.md",
  "docs/adr/0119-mcp-permission-comparison.md",
  "docs/adr/0120-mcp-database-checks.md",
  "docs/adr/0121-mcp-directory-views.md",
  "docs/adr/0122-mcp-directory-workspace.md",
  "docs/adr/0123-mcp-pilot-reads.md",
  "docs/adr/0124-mcp-agent-resources.md",
  "docs/adr/0125-mcp-current-access.md",
  "docs/adr/0126-mcp-skill-extension.md",
  "docs/adr/0127-mcp-search-view.md",
  "docs/adr/0128-mcp-graph-bindings.md",
  "docs/adr/0129-mcp-graph-permissions.md",
  "docs/adr/0130-mcp-consent.md",
  "docs/adr/0131-mcp-sender-proofs.md",
  "docs/adr/0132-mcp-oauth-hosts.md",
  "docs/adr/0133-mcp-key-comparison.md",
  "docs/adr/0134-mcp-product-audience.md",
  "docs/adr/0135-mcp-product-guides.md",
  "docs/adr/0136-mcp-proposal-check.md",
  "docs/adr/0137-mcp-scope-coverage.md",
  "docs/adr/0138-mcp-public-key.md",
  "docs/adr/0139-mcp-command-stores.md",
  "docs/adr/0140-mcp-python-products.md",
  "docs/adr/0141-mcp-key-redaction.md",
  "docs/adr/0142-mcp-list-selection.md",
  "docs/adr/0143-mcp-discovery-work.md",
  "docs/adr/0144-mcp-guide-releases.md",
  "docs/adr/0145-mcp-search-filter.md",
  "docs/adr/0146-mcp-practice.md",
  "docs/adr/0147-mcp-build-materials.md",
  "docs/adr/0148-mcp-fixed-sample.md",
  "docs/adr/0149-mcp-ranked-windows.md",
  "docs/adr/0150-mcp-targets.md",
  "docs/adr/0151-mcp-scope-preview.md",
  "docs/adr/0152-mcp-fixed-reads.md",
  "docs/adr/0153-mcp-read-checks.md",
  "docs/adr/0154-mcp-workflows.md",
  "docs/adr/0155-mcp-selected-discovery.md",
  "docs/adr/0156-mcp-conditional-reads.md",
  "docs/adr/0157-mcp-read-plans.md",
  "docs/adr/0158-mcp-pilot-isolation.md",
  "docs/adr/0159-mcp-target-materials.md",
  "docs/adr/0160-mcp-release-evidence.md",
  "docs/adr/0161-mcp-persistent-quota.md",
  "docs/adr/0162-mcp-read-group.md",
  "docs/adr/0163-mcp-local-reads.md",
  "docs/adr/0164-mcp-read-selection.md",
  "docs/adr/0165-mcp-group-plans.md",
  "docs/adr/0166-mcp-private-resolution.md",
  "docs/adr/0167-mcp-read-grants.md",
  "docs/adr/0168-mcp-exact-receipts.md",
  "docs/adr/0169-mcp-fixed-inputs.md",
  "docs/adr/0170-mcp-consent-reads.md",
  "docs/adr/0171-mcp-schema-v2.md",
  "docs/adr/0172-mcp-approval-work.md",
  "docs/adr/0173-mcp-safety.md",
  "docs/adr/0174-mcp-binding.md",
  "docs/adr/0175-mcp-redemptions.md",
  "docs/adr/0176-mcp-waves.md",
  "docs/adr/0177-mcp-run.md",
  "docs/adr/0178-mcp-joint.md",
  "docs/adr/0179-mcp-parallel.md",
  "docs/adr/0180-mcp-definitions.md",
  "docs/adr/0181-mcp-changes.md",
  "docs/adr/0182-mcp-client-changes.md",
  "docs/adr/0183-mcp-review-limit.md",
  "docs/adr/0184-mcp-vote-evidence.md",
  "docs/adr/0185-mcp-approval-minimums.md",
  "docs/adr/0186-mcp-approval-checks.md",
  "docs/adr/0187-mcp-group-grants.md",
  "docs/adr/0188-mcp-policy-floor.md",
  "docs/adr/0189-mcp-mandate-evidence.md",
  "docs/adr/0190-mcp-policy-service.md",
  "docs/adr/0191-mcp-spending-history.md",
  "docs/adr/0192-mcp-input-limits.md",
  "docs/adr/0193-mcp-input-editor.md",
  "docs/adr/0194-mcp-review-view.md",
  "docs/adr/0195-mcp-agent-reads.md",
  "docs/adr/0196-mcp-agent-policy.md",
  "docs/adr/0197-mcp-decision-browser.md",
  "docs/adr/0198-mcp-agent-spend.md",
  "docs/adr/0199-mcp-agent-requirements.md",
  "docs/adr/0200-mcp-agent-receipts.md",
  "docs/adr/0201-mcp-product-tickets.md",
  "docs/adr/0202-mcp-python-tickets.md",
  "docs/adr/0203-mcp-key-slots.md",
  "docs/adr/0204-mcp-oauth-tickets.md",
  "docs/adr/0205-mcp-personal-tickets.md",
  "docs/adr/0206-mcp-disconnect.md",
  "docs/adr/0207-mcp-read-budget.md",
  "docs/adr/0208-mcp-budget-resolution.md",
  "docs/adr/0209-mcp-group-tickets.md",
  "docs/adr/0210-mcp-pool-authority.md",
  "docs/adr/0211-mcp-workspace-rehearsal.md",
  "docs/adr/0212-mcp-worker-starter.md",
  "docs/adr/0213-mcp-record-lookup.md",
  "docs/adr/0214-mcp-service-composition.md",
  "docs/adr/0215-mcp-record-targets.md",
  "docs/adr/0216-mcp-owner-targets.md",
  "docs/adr/0217-mcp-owner-runtime.md",
  "docs/adr/0218-mcp-pilot-outputs.md",
  "docs/adr/0219-mcp-target-payload.md",
  "docs/adr/0220-mcp-fixture-modules.md",
  "docs/adr/0221-mcp-service-package.md",
  "docs/adr/0222-mcp-ticket-plans.md",
  "docs/adr/0223-mcp-issue-together.md",
  "docs/adr/0224-mcp-schema-packing.md",
  "docs/adr/0225-mcp-client-guides.md",
  "docs/adr/0226-mcp-ticket-snapshot.md",
  "docs/adr/0227-mcp-ticket-evidence.md",
  "docs/adr/0228-mcp-ticket-view.md",
  "docs/adr/0229-mcp-concurrent-inspections.md",
  "docs/adr/0230-mcp-skill-installation.md",
  "docs/adr/0231-mcp-personal-ticket-menu.md",
  "docs/adr/0232-mcp-ticket-clients.md",
  "docs/adr/0233-mcp-ticket-desktop.md",
  "docs/adr/0234-mcp-application-invocations.md",
  "docs/adr/0235-mcp-private-directory.md",
  "docs/adr/0236-mcp-scoped-metadata.md",
  "docs/adr/0237-mcp-signed-capacity.md",
  "docs/adr/0238-mcp-page-work.md",
  "docs/adr/0239-mcp-host-inventory.md",
  "docs/adr/0240-mcp-inventory-review.md",
  "docs/adr/0241-mcp-source-review.md",
  "docs/adr/0242-mcp-browser-source-comparison.md",
  "docs/adr/0243-mcp-python-local-reads.md",
  "docs/adr/0244-mcp-postgres-python.md",
  "docs/adr/0245-mcp-sqlite-claims.md",
  "docs/adr/0246-mcp-permission-review-cost.md",
  "docs/adr/0247-mcp-record-lookups.md",
  "docs/adr/0248-mcp-postgres-starter.md",
  "docs/adr/0249-mcp-record-snapshot.md",
  "docs/adr/0250-mcp-candor-ticket-ownership.md",
  "docs/adr/0251-mcp-service-review-limits.md",
  "docs/adr/0252-mcp-deployment-guides.md",
  "docs/adr/0253-mcp-membership-fixtures.md",
  "docs/adr/0254-mcp-private-policy.md",
  "docs/adr/0255-mcp-service-inventory.md",
  "docs/adr/0256-mcp-policy-receiver.md",
  "docs/adr/0257-mcp-service-credentials.md",
];
const pages = [
  "integrations/mcp/practice/README.md", "integrations/mcp/practice/SKILL.md",
  "docs/mcp.md", "docs/runbooks/mcp.md", "docs/runbooks/mcp-health.md", "docs/runbooks/mcp-targets.md", "docs/runbooks/mcp-record-targets.md", "docs/runbooks/mcp-owner-targets.md", "docs/runbooks/mcp-release-evidence.md", "docs/testing/mcp.md", "docs/testing/mcp-evidence.md", "docs/testing/mcp-policy-service.md",
  "docs/specs/mcp-gateway.md", "docs/specs/mcp-local.md", "docs/specs/mcp-worker-starter.md", "docs/specs/mcp-service-composition.md", "docs/specs/mcp-products.md", "docs/specs/mcp-ecosystem.md", "docs/specs/mcp-product-guide.md",
  "docs/specs/mcp-permissions.md", "docs/specs/mcp-workflows.md", "integrations/mcp/README.md", "integrations/mcp/stdio/README.md",
  "packages/sdk/README.md", "apps/mcp/README.md", "integrations/mcp/python/README.md", ...adrs,
];

test("the operator, product and client guides point at actual repository files and sections", () => {
  const missing = [];
  for (const source of pages) {
    const prose = read(source).replace(/```[\s\S]*?```/g, "");
    for (const [, link] of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:\/\//.test(link)) continue;
      const [name, anchor] = link.split("#");
      const target = name ? join(dirname(source), name) : source;
      const full = resolve(platform, target);
      if (relative(dirname(resolve(platform)), full).startsWith("..") || !existsSync(full)) {
        missing.push({ source, link });
      } else if (anchor && pages.includes(target)) {
        const headings = Array.from(read(target).matchAll(/^#+\s+(.+)/gm), ([, title]) =>
          title.toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s/g, "-"));
        if (!headings.includes(anchor)) missing.push({ source, link });
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("the decision map covers each numbered decision once and the overview matches generated tool counts", () => {
  const overview = read("docs/mcp.md");
  const decisions = adrs.flatMap(adr => [...read(adr).matchAll(/^\| D(\d+) \|/gm)].map(([, n]) => Number(n)));
  assert.ok(decisions.length >= 1964);
  assert.deepEqual(decisions, decisions.map((_, index) => index + 1));
  const ranges = Array.from(overview.matchAll(/\[D(\d+)–D(\d+)\]\(adr\/([^)]+)\)/g));
  const mapped = ranges.flatMap(([, start, end, filename]) => {
    const content = read("docs/adr/" + filename);
    return Array.from({ length: Number(end) - Number(start) + 1 }, (_, offset) => {
      const id = Number(start) + offset;
      assert.ok(content.includes("| D" + String(id).padStart(2, "0") + " |"), filename + " D" + id);
      return id;
    });
  });
  assert.deepEqual(mapped, decisions);
  const inventory = read("docs/specs/mcp-products.md");
  const tools = [...inventory.matchAll(/^\| `[a-z0-9-]+_[^`]+` \| (?:read|write|destructive|external) \|/gm)].length;
  assert.ok(tools > 0);
  assert.ok(overview.includes("**" + tools + " tools**"));
});
test("standalone agent, product and engineering skills stay in sync without overwriting local edits", t => {
  const root = mkdtempSync(join(tmpdir(), "mcp-skills-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "skills");
  const run = (...args) => spawnSync(process.execPath, [
    resolve(platform, "integrations/mcp/install-skills.mjs"), "--out", directory, "--set", ...args,
  ], { encoding: "utf8" });
  assert.equal(run("all", "--check").status, 1);
  assert.equal(existsSync(directory), false);
  assert.equal(run("engineering").status, 0);
  assert.equal(run("engineering", "--check").status, 0);
  assert.equal(run("agents", "--check").status, 1);
  for (const skill of ["admetos-onboard", "admetos-mcp-release"]) {
    const file = skill + "/SKILL.md";
    assert.equal(read(join(directory, file)), read("integrations/mcp/engineering/" + file));
  }
  const file = join(directory, "admetos-onboard/SKILL.md");
  const original = read(file);
  writeFileSync(file, "local changes");
  assert.equal(run("all").status, 1);
  assert.equal(run("all", "--check").status, 1);
  assert.equal(read(file), "local changes");
  assert.equal(existsSync(join(directory, "admetos-setup")), false);
  writeFileSync(file, original);
  assert.equal(run("products", "--product", "../private").status, 1);
  assert.equal(run("products", "--product", "drive", "--product", "drive").status, 1);
  assert.equal(run("agents", "--product", "drive").status, 1);
  assert.match(run("products", "--product", "drive", "--product", "billing").stdout, /Verified 2 skills. Added 2/);
  assert.equal(run("products", "--product", "billing", "--check").status, 0);
  assert.equal(run("products", "--product", "research", "--check").status, 1);
  assert.equal(run("all").status, 0);
  assert.equal(run("all", "--check").stdout.trim(), "Verified " + (9 + registry.products.length) + " skills. Added 0.");
  assert.equal(run("products", "--check").stdout.trim(), "Verified " + registry.products.length + " skills. Added 0.");
  for (const id of registry.products) {
    const path = "admetos-app-" + id + "/SKILL.md";
    assert.equal(read(join(directory, path)), read("integrations/mcp/products/" + path));
  }
  assert.match(run("agents").stdout, /Verified 7 skills. Added 0/);
  for (const name of ["setup", "discover", "context", "operate", "change", "recover", "workflows"]) {
    const path = "admetos-" + name + "/SKILL.md";
    assert.equal(read(join(directory, path)), read("integrations/mcp/skills/" + path));
  }
  if (process.platform !== "win32") {
    rmSync(file);
    symlinkSync(resolve(platform, "integrations/mcp/engineering/admetos-onboard/SKILL.md"), file);
    assert.equal(run("engineering", "--check").status, 1);
  }
});

test("the search decisions can be reproduced from every recorded trial without a timing gate", () => {
  const { format, experiments, maxIncreaseBps, maxRegretBps, independent } = JSON.parse(read("docs/testing/mcp-search-trials.json"));
  assert.equal(format, "admetos.mcp-search-trials/v1");
  assert.deepEqual(experiments.map(x => x.name), ["prefixes", "combined"]);
  assert.deepEqual([maxIncreaseBps, maxRegretBps], [1500, 2500]);
  assert.deepEqual(independent.profiles, experiments[1].profiles);
  assert.match(independent.sourceSha256, /^[0-9a-f]{64}$/);
  assert.match(independent.fixtureResultSha256, /^[0-9a-f]{64}$/);
  assert.equal(independent.medianNanoseconds.length, 32);
  for (const [i, [kind, series, run, variant, ...values]] of independent.medianNanoseconds.entries()) {
    assert.equal(kind, i % 16 < 8 ? "substitution" : "control");
    assert.equal(series, 1 + Math.floor(i / 16));
    assert.equal(run, 1 + i % 8);
    assert.equal(variant, "ABBABAAB"[i % 8] === "A" ? "prior" : "current");
    assert.equal(values.length, independent.profiles.length);
    assert.ok(values.every(n => n > 0 && Number.isSafeInteger(2 * n)));
  }
  for (const { columns, profiles, runs, medianNanoseconds, choice, worstRegretBps } of experiments) {
    assert.equal(columns[0], "initial");
    assert.equal(new Set(columns).size, columns.length);
    const rows = new Set(profiles.flatMap(name => Array.from({ length: runs }, (_, i) => name + "/" + (i + 1))));
    const worst = new Array(columns.length).fill(0);
    for (const [profile, run, ...values] of medianNanoseconds) {
      assert.ok(rows.delete(profile + "/" + run));
      assert.equal(values.length, columns.length);
      assert.ok(values.every(value => Number.isSafeInteger(value) && value > 0));
      const best = Math.min(...values);
      for (const [i, t] of values.entries()) {
        const relative = Math.round(t * 10_000 / values[0]) - 10_000;
        const regret = Math.round(t * 10_000 / best) - 10_000;
        worst[i] = relative > maxIncreaseBps ? Infinity : Math.max(worst[i], regret);
      }
    }
    assert.equal(rows.size, 0);
    const cost = Math.min(...worst);
    assert.ok(cost <= maxRegretBps);
    assert.equal(worstRegretBps, cost);
    assert.equal(choice, columns[worst.indexOf(cost)]);
    assert.equal(worst.filter(x => x === cost).length, 1);
  }
});

test("replays the paired group trials and rejects invalid evidence", async () => {
  const { report, collectGroupRun } = await import("../../../apps/mcp/bench/read-group.mjs");
  const raw = read("docs/testing/mcp-group-trials.json");
  const dataset = JSON.parse(raw);
  const [fixed, agent] = report(dataset);
  assert.deepEqual([fixed, agent].map(r => [
    r.actor, r.pairs, r.faster, r.fasterFirst, r.fasterSecond, r.fewerBytes, r.medianSavedUs,
    r.parallel.bodyBytes, r.group.bodyBytes, r.runs.map(run => run.faster),
  ]), [
    ["fixed", 240, 229, 115, 114, 240, 37184, 652194, 526665, [75, 76, 78]],
    ["agent", 240, 220, 110, 110, 240, 24586, 635166, 505077, [71, 71, 78]],
  ]);
  assert.deepEqual(agent.group.latencyUs, [73928, 148749, 211570, 400156]);
  assert.deepEqual(agent.parallel.latencyUs, [99361, 162052, 225652, 376229]);
  for (const change of [
    r => r.pop(), r => r[0] = r[2],
    r => r[0].observations.agent.shift(),
    r => r[0].observations.agent[0].cohort++,
    r => r[1].observations.fixed[0].order = "parallel",
    r => r[2].observations.fixed[0].group[2] = -1,
    r => r[2].observations.agent[22].parallel.push(1),
    r => r[1].observations.fixed[10].group[1] = 0.1,
    r => r[2].observations.agent[43].extra = "unexpected",
  ]) {
    const broken = JSON.parse(raw);
    change(broken.runs);
    assert.throws(() => report(broken));
  }
  const line = "MCP_GROUP_TRIALS " + JSON.stringify(dataset.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectGroupRun(line + done), dataset.runs[0]);
  assert.throws(() => collectGroupRun(line));
  assert.throws(() => collectGroupRun(line + "\n" + line + done));
});

test("replays private issuer trials only for complete paired workloads", async () => {
  const { report, collectResolutionRun } = await import("../../../apps/mcp/bench/read-resolution.mjs");
  const raw = read("docs/testing/mcp-resolution-trials.json");
  const dataset = JSON.parse(raw);
  const metrics = report(dataset);
  assert.equal(metrics.length, 6);
  assert(metrics.every(m => m.pairs === 144 && m.clusters === 18 && m.runs.length === 3));
  assert.deepEqual(metrics.map(m => [m.faster, m.medianSavedUs, m.positiveMedian]), [[105,3239,15],[87,1893,9],[82,2052,10],[98,2655,13],[66,-638,6],[77,520,10]]);
  for (const change of [
    r => r.pop(), r => r[0] = r[2], r => r[0].observations.shift(),
    r => r[0].observations[0].cohort++, r => r[1].observations[0].kind = "agent",
    r => r[1].observations[0].order = "invalid", r => r[1].observations[0].task = "check",
    r => r[1].observations[36].combined = 0,
    r => r[2].observations[45].separate = 0.1,
    r => r[2].observations[133].extra = "unexpected",
  ]) {
    const broken = JSON.parse(raw);
    change(broken.runs);
    assert.throws(() => report(broken));
  }
  const line = "MCP_RESOLUTION_TRIALS " + JSON.stringify(dataset.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectResolutionRun(line + done), dataset.runs[0]);
  for (const bad of [line, done + line, line + done + done, line + "\n" + line + done, line + done.replace("(2)", "(3)")]) {
    assert.throws(() => collectResolutionRun(bad));
  }
});

test("replays the nine grouped action workloads and refuses incomplete or repeated processes", async () => {
  const { report, collectGrantRun } = await import("../../../apps/mcp/bench/group-grants.mjs");
  const raw = read("docs/testing/mcp-grant-trials.json");
  const dataset = JSON.parse(raw);
  const metrics = report(dataset);
  assert.equal(metrics.length, 9);
  assert(metrics.every(m => m.pairs === 108 && m.clusters === 18 && m.runs.length === 3));
  assert.deepEqual(metrics.map(m => [m.faster, m.medianSavedUs, m.positiveMedian]), [[67,3068,11],[70,2833,11],[84,6221,16],[79,3378,15],[81,4260,15],[85,8616,14],[68,2336,11],[73,4459,13],[87,8360,16]]);
  for (const change of [
    r => r.pop(), r => r[0] = r[2], r => r[0].observations.shift(),
    r => r[0].observations[0].cohort++, r => r[1].observations[0].kind = "agent",
    r => r[1].observations[0].order = "separate", r => r[1].observations[0].task = "pair",
    r => r[1].observations[36].combined = 0,
    r => r[2].observations[45].separate = 0.1,
    r => r[2].observations[133].extra = "unexpected",
  ]) {
    const broken = JSON.parse(raw);
    change(broken.runs);
    assert.throws(() => report(broken));
  }
  const line = "MCP_GRANT_TRIALS " + JSON.stringify(dataset.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectGrantRun(line + done), dataset.runs[0]);
  for (const bad of [line, done + line, line + done + done, line + "\n" + line + done, line + done.replace("(2)", "(3)")]) {
    assert.throws(() => collectGrantRun(bad));
  }
});

test("checks every matched wave trial including the full treatment order", async () => {
  const { report, collectWaveRun } = await import("../../../apps/mcp/bench/read-waves.mjs");
  const raw = read("docs/testing/mcp-wave-trials.json");
  const data = JSON.parse(raw);
  const rows = report(data);
  assert.deepEqual(rows.map(r => r.metrics.map(t => t.totalUs)), [
    [[163593, 248064, 408983, 408983], [157818, 239625, 402557, 402557], [144242, 198316, 376455, 376455]],
    [[144243, 209168, 356903, 356903], [134997, 174727, 235356, 235356], [126438, 179663, 279287, 279287]],
  ]);
  assert.deepEqual(rows.map(r => r.comparisons.map(m => [m.faster, m.fasterEarlier, m.fasterLater, m.medianSavedUs])), [
    [[54,24,30,5979], [78,42,36,20210], [70,39,31,10894]],
    [[60,30,30,11143], [74,34,40,19874], [59,33,26,12074]],
  ]);
  for (const mutate of [
    r => r.pop(), r => r[2] = r[1], r => r[0].samples++,
    r => r[1].observations.agent.pop(), r => r[0].observations.fixed[1].extra = 1,
    r => r[2].observations.fixed[12].cohort++, r => r[2].observations.agent[14].order++,
    r => r[1].observations.fixed[20].trials.reverse(), r => r[0].observations.agent[13].trials[2].pop(),
    r => r[2].observations.fixed[3].trials[1][3]++, r => r[0].observations.agent[0].trials[2][1] = 0,
    r => r[2].observations.agent[17].trials[0][2] = 40000000, r => r[2].observations.fixed[29].trials[2][4] = 4.2,
  ]) {
    const broken = JSON.parse(raw);
    mutate(broken.runs);
    assert.throws(() => report(broken));
  }
  const sample = data.runs[0];
  const line = "MCP_WAVE_TRIALS " + JSON.stringify(sample);
  const done = "\n Test Files  2 passed (2)\n Tests  2 passed (2)\n";
  assert.deepEqual(collectWaveRun(line + done), sample);
  for (const broken of [line, done + line, line + "\n" + line + done, line + done.replace("2 passed", "1 failed")]) {
    assert.throws(() => collectWaveRun(broken));
  }
});

test("requires three distinct complete private budget workloads", async () => {
  const { report, collectBudgetRun } = await import("../../../apps/mcp/bench/read-budgets.mjs");
  const raw = read("docs/testing/mcp-budget-trials.json");
  const dataset = JSON.parse(raw);
  const metrics = report(dataset);
  assert.equal(metrics.length, 6);
  assert(metrics.every(m => m.pairs === 144 && m.clusters === 18 && m.runs.length === 3));
  assert.deepEqual(metrics.map(m => [m.faster, m.medianSavedUs, m.positiveMedian]), [[104,5314,16],[105,6975,16],[95,6184,12],[95,8009,14],[104,3838,14],[107,5360,18]]);
  for (const change of [
    r => r.pop(), r => r[0] = r[2], r => r[0].observations.shift(),
    r => r[0].observations[0].cohort++, r => r[1].observations[0].kind = "agent",
    r => r[1].observations[0].order = "invalid", r => r[1].observations[0].size = 0,
    r => r[1].observations[36].combined = 0,
    r => r[2].observations[45].separate = 0.1,
    r => r[2].observations[133].extra = "unexpected",
  ]) {
    const broken = JSON.parse(raw);
    change(broken.runs);
    assert.throws(() => report(broken));
  }
  const line = "MCP_BUDGET_TRIALS " + JSON.stringify(dataset.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectBudgetRun(line + done), dataset.runs[0]);
  for (const bad of [line, done + line, line + done + done, line + "\n" + line + done, line + done.replace("(2)", "(3)")]) {
    assert.throws(() => collectBudgetRun(bad));
  }
});

test("replays all six record policies and rejects missing, reordered or duplicate Worker measurements", async () => {
  const { report, collectRecordRun } = await import("../../../apps/mcp/bench/read-records.mjs");
  const raw = read("docs/testing/mcp-record-trials.json");
  const dataset = JSON.parse(raw);
  const metrics = report(dataset);
  assert.equal(metrics.length, 6);
  assert(metrics.every(m => m.pairs === 144 && m.clusters === 18 && m.runs.length === 3));
  assert.deepEqual(metrics.map(m => [m.faster, m.medianSavedUs, m.positiveMedian]), [
    [85,1119,11], [113,2195,16], [105,2225,14], [86,1463,9], [101,1274,14], [91,1735,9],
  ]);
  for (const change of [
    r => r.shift(), r => r[0] = r[1], r => r[1].samples++, r => r[0].observations.reverse(),
    r => r[2].observations[13].cohort++, r => r[2].observations[5].kind = "owner",
    r => r[1].observations[24].order = "earlier", r => r[0].observations[12].task = "unknown",
    r => r[1].observations[60].combined = 0, r => r[1].observations[111].separate = 30_000_001,
    r => r[0].observations[2].extra = "unexpected",
  ]) {
    const broken = JSON.parse(raw);
    change(broken.runs);
    assert.throws(() => report(broken));
  }
  const line = "MCP_RECORD_TRIALS " + JSON.stringify(dataset.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectRecordRun(line + done), dataset.runs[0]);
  for (const invalid of [line, done + line, line + done + done, line + "\n" + line + done, line + done.replace("(2)", "(3)")]) {
    assert.throws(() => collectRecordRun(invalid));
  }
});

test("replays all twelve ticket plan workloads and rejects missing, reordered or duplicate Worker measurements", async () => {
  const { report, collectPlanRun } = await import("../../../apps/mcp/bench/ticket-plans.mjs");
  const raw = read("docs/testing/mcp-plan-trials.json");
  const dataset = JSON.parse(raw);
  const metrics = report(dataset);
  assert.equal(metrics.length, 12);
  assert(metrics.every(m => m.pairs === 144 && m.clusters === 24 && m.runs.length === 3));
  assert.deepEqual(metrics.map(m => [m.faster, m.medianSavedUs, m.positiveMedian]), [
    [136,44956,24], [141,45570,24], [141,29902,24], [139,33101,24],
    [137,34607,24], [136,35536,24], [138,22532,24], [139,24093,24],
    [133,26804,24], [136,26541,24], [139,15642,24], [137,16582,24],
  ]);
  for (const change of [
    r => r.shift(), r => r[0] = r[1], r => r[1].samples++, r => r[0].observations.reverse(),
    r => r[2].observations[13].cohort++, r => r[2].observations[5].kind = "owner",
    r => r[1].observations[24].order = "earlier", r => r[0].observations[12].task = "unknown",
    r => r[1].observations[60].combined = 0, r => r[1].observations[111].separate = 30_000_001,
    r => r[0].observations[2].extra = "unexpected",
  ]) {
    const broken = JSON.parse(raw);
    change(broken.runs);
    assert.throws(() => report(broken));
  }
  const line = "MCP_PLAN_TRIALS " + JSON.stringify(dataset.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectPlanRun(line + done), dataset.runs[0]);
  for (const invalid of [line, done + line, line + done + done, line + "\n" + line + done, line + done.replace("(2)", "(3)")]) {
    assert.throws(() => collectPlanRun(invalid));
  }
});

test("validates both cold inspection releases and their issuer grant distributions", async () => {
  const { collectBurstRun, report } = await import("../../../apps/mcp/bench/bursts.mjs");
  const raw = read("docs/testing/mcp-burst-trials.json");
  const dataset = JSON.parse(raw);
  const [before, after] = report(dataset);
  assert.equal(before.separate.grants, 216);
  assert.deepEqual(before.runs.map(r => r.combined.grants), [132, 132, 140]);
  assert.equal(before.combined.most, 16);
  assert.equal(after.separate.grants, 216);
  assert.deepEqual(after.runs.map(r => r.combined.grants), [96,92,98]);
  assert.equal(after.combined.most, 4);
  assert.deepEqual(after.cases.map(c => [c.combined.repeated, c.wins, c.medianSavedUs]), [
    [4,12,24309], [6,13,45569], [5,9,-21457], [7,12,20735], [6,13,31853], [7,13,32342]
  ]);
  for (const change of [
    d => d.baseline.runs.pop(), d => d.baseline.node = "v1",
    d => d.scheduled.runs[0] = d.scheduled.runs[1],
    d => d.scheduled.runs[1] = d.baseline.runs[1],
    d => d.baseline.runs[2].observations.reverse(),
    d => d.baseline.runs[1].observations[2].order = "invalid",
    d => d.baseline.runs[1].observations[21].kind = "owner",
    d => d.scheduled.runs[0].observations[10].separate.times.pop(),
    d => d.scheduled.runs[1].observations[11].combined.times[6] = 0,
    d => d.scheduled.runs[0].observations[5].combined.grants.shift(),
    d => d.scheduled.runs[0].observations[0].separate.grants.push(1),
    d => d.scheduled.runs[0].observations[1].combined.grants[0] = 0,
    d => d.scheduled.runs[2].observations[6].combined.grants[1] = 9,
    d => d.scheduled.runs[0].observations[4].separate.identity = "private",
    d => d.scheduled.runs[1].observations[1].extra = 1,
  ]) {
    const broken = JSON.parse(raw);
    change(broken);
    assert.throws(() => report(broken));
  }
  const line = "MCP_BURST_TRIALS " + JSON.stringify(dataset.scheduled.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectBurstRun(line + done), dataset.scheduled.runs[0]);
  for (const invalid of [done + line, line, line + done + done, line + "\n" + line + done]) {
    assert.throws(() => collectBurstRun(invalid));
  }
});

test("matches the installed, advertised and documented guide selections", async () => {
  const base = "integrations/mcp/";
  const { skillPlan } = await import("../skill-selection.mjs");
  const spec = read("docs/specs/mcp-gateway.md");
  const client = read(base + "README.md");
  const plan = set => skillPlan({ set });
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];
  for (const [set, file] of [
    ["agents", "guides"], ["products", "product-guides"], ["governed", "agent-guides"], ["ticketed", "ticket-guides"],
  ]) {
    const { record, files } = await plan(set);
    const guides = JSON.parse(read("apps/mcp/src/" + file + ".json"));
    const names = guides.map(({ name }) => name);
    assert.deepEqual(names.slice().sort(), record.entries.map(e => e.name));
    for (const { name, size, text, digest } of guides) {
      const entry = files.get(name);
      assert.deepEqual([entry.size, entry.bytes.toString(), entry.digest], [size, text, digest]);
      if (set === "governed" || set === "ticketed") assert(spec.includes("admetos://skills/" + name + "/SKILL.md"));
    }
    const count = words[guides.length] ?? String(guides.length);
    if (set === "agents") {
      assert(spec.includes(count + " shared guides"));
      assert(spec.includes("One page with " + count + " entries."));
      assert(spec.toLowerCase().includes("| no cursor | " + count + " names, titles"));
    }
    if (set === "products") assert(spec.includes(count + " optional product guides"));
    if (set === "governed") assert(spec.includes(count + " resource and " + count + " modern skill"));
  }
  assert(client.includes("installs the " + (await plan("all")).files.size + " standard files"));
  for (const set of ["governed", "practice", "ticketed"]) {
    const { files } = await plan(set);
    assert.equal(files.size, 1);
    for (const name of files.keys()) assert(!(await plan("all")).files.has(name));
  }
});

test("replays matched private directory trials and rejects malformed, reordered or duplicated inputs", async () => {
  const { collectDirectoryRun, report } = await import("../../../apps/mcp/bench/directory-wire.mjs");
  const raw = read("docs/testing/mcp-directory-trials.json");
  const dataset = JSON.parse(raw);
  const metrics = report(dataset);
  assert.deepEqual(metrics.map(r => [r.task, r.pairs, r.clusters]), [
    ["cold", 48, 48], ["search", 672, 48], ["describe", 672, 48], ["selection", 672, 48],
  ]);
  assert.deepEqual(metrics.map(r => [r.faster, r.medianSavedUs, r.positiveMedian]), [[24,-16,24],[297,-1070,11],[318,-581,14],[323,-717,16]]);
  for (const change of [
    runs => runs.pop(), runs => runs[2] = runs[0], runs => runs[0].observations.pop(),
    runs => runs[1].observations[0].order = "compact", runs => runs[1].observations[2].task = "cold",
    runs => runs[2].observations[11].cohort++, runs => runs[2].observations[10].json = 0,
    runs => runs[0].observations[21].compact = 1.5, runs => runs[2].observations[400].extra = "private",
  ]) {
    const broken = JSON.parse(raw);
    change(broken.runs);
    assert.throws(() => report(broken));
  }
  const line = "MCP_DIRECTORY_TRIALS " + JSON.stringify(dataset.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectDirectoryRun(line + done), dataset.runs[0]);
  for (const input of [line, done + line, line + done + done, line + "\n" + line + done, line + done.replace("(2)", "(3)")]) {
    assert.throws(() => collectDirectoryRun(input));
  }
});

test("replays matched scoped metadata trials and rejects malformed, reordered or duplicated inputs", async () => {
  const { collectReuseRun, report } = await import("../../../apps/mcp/bench/metadata-reuse.mjs");
  const raw = read("docs/testing/mcp-reuse-trials.json");
  const dataset = JSON.parse(raw);
  const metrics = report(dataset);
  assert.deepEqual(metrics.map(r => [r.task, r.pairs, r.clusters]), [
    ["menu", 192, 24], ["search", 192, 24],
  ]);
  assert.deepEqual(metrics.map(r => [r.faster, r.medianSavedUs, r.positiveMedian]), [[188,70335,24],[191,73649,24]]);
  for (const change of [
    runs => runs.pop(), runs => runs[2] = runs[0], runs => runs[0].observations.pop(),
    runs => runs[1].observations[0].order = "combined", runs => runs[1].observations[2].task = "cold",
    runs => runs[2].observations[11].cohort++, runs => runs[2].observations[10].separate = 0,
    runs => runs[0].issued.combined++, runs => runs[0].observations[21].combined = 1.5, runs => runs[2].observations[100].extra = "private",
  ]) {
    const broken = JSON.parse(raw);
    change(broken.runs);
    assert.throws(() => report(broken));
  }
  const line = "MCP_REUSE_TRIALS " + JSON.stringify(dataset.runs[0]);
  const done = "\n Test Files  2 passed (2)\n      Tests  2 passed (2)\n";
  assert.deepEqual(collectReuseRun(line + done), dataset.runs[0]);
  for (const input of [line, done + line, line + done + done, line + "\n" + line + done, line + done.replace("(2)", "(3)")]) {
    assert.throws(() => collectReuseRun(input));
  }
});

test("replays ordered page work trials and rejects malformed projections, timing or completion", async () => {
  const { collectPageRun, report } = await import("../../../apps/mcp/bench/page-work.mjs");
  const raw = read("docs/testing/mcp-page-trials.json");
  const data = JSON.parse(raw);
  assert.deepEqual(report(data).map(x => [x.key, x.pairs]), [["full",60],["editor",60],["narrow",60],["small",60]]);
  for (const mutate of [
    runs => runs.shift(), runs => runs[0] = runs[2], runs => runs[2].reverse(),
    runs => runs[1][1].batches[0]++, runs => runs[0][1].opened[1]--, runs => runs[2][3].returned = 0,
    runs => runs[0][0].extra = "unknown", runs => runs[0][1].trials.pop(),
    runs => runs[1][0].trials[0][0] = 0, runs => runs[1][0].trials[1][1] = 0,
    runs => runs[1][0].trials[1][1] = 1.5, runs => runs[1][0].trials[1][2] = 30_000_001,
  ]) {
    const invalid = JSON.parse(raw);
    mutate(invalid.runs);
    assert.throws(() => report(invalid));
  }
  const source = data.runs[0].map(row => "MCP_PAGE_WORK " + JSON.stringify({ ...row,
    trials: row.trials.map(([order, a, b]) => [order, a / 1000, b / 1000]) })).join("\n");
  const done = "\n Test Files  1 passed (1)\n      Tests  4 passed (4)\n";
  assert.deepEqual(collectPageRun(source + done), data.runs[0]);
  for (const invalid of [source, source + done + done, done + source, source + "\n" + source + done, source + done.replace("4", "5")]) {
    assert.throws(() => collectPageRun(invalid));
  }
});

test("SQLite timing pairs preserve width, order and durable admission counts", () => {
  const data = JSON.parse(read("docs/testing/mcp-sqlite-trials.json"));
  assert.deepEqual(Object.keys(data).sort(), ["approved","chunk","fields","format","package","pairs","python","sqlite"]);
  assert.equal(data.format, "admetos.mcp-sqlite-trials/v1");
  assert.equal(data.approved, false);
  assert.equal(data.chunk, 32);
  assert.equal(data.package, "0.9.0rc8");
  for (const key of ["python", "sqlite"]) assert.match(data[key], /^\d+\.\d+\.\d+$/);
  assert.deepEqual(data.fields, ["width", "first", "independentUs", "queuedUs", "independentRows", "queuedRows"]);
  assert.equal(data.pairs.length, 140);
  const widths = [1,8,32,64,128];
  for (const [i, pair] of data.pairs.entries()) {
    const [width, first, before, after, independentRows, queuedRows] = pair;
    const offset = i - 100;
    assert.equal(pair.length, 6);
    assert.equal(width, i < 100 ? 1 : widths[offset % 10 < 5 ? offset % 5 : 4 - offset % 5]);
    assert.equal(first, i % 2 === 0 ? "independent" : "queued");
    assert([before, after].every(n => Number.isSafeInteger(n) && n > 0 && n <= 60_000_000));
    assert(Number.isInteger(independentRows) && independentRows >= 0 && independentRows <= width);
    assert.equal(queuedRows, width);
  }
});

test("permission cost observations keep both launch orders, report units and workspace sizes", () => {
  const data = JSON.parse(read("docs/testing/mcp-comparison-trials.json"));
  assert.equal(data.format, "admetos.mcp-review-cost/v1");
  assert.equal(data.approved, false);
  assert.match(data.baseline, /^[a-f0-9]{40}$/);
  assert.match(data.node, /^\d+\.\d+\.\d+$/);
  assert.equal(data.warmup, 5);
  assert.equal(data.batches, 41);
  assert.deepEqual(data.fields, ["first", "beforeMedianNs", "beforeP95Ns", "afterMedianNs", "afterP95Ns"]);
  assert.deepEqual(data.cases.map(c => [c.label, c.bytes, c.batch]), [
    ["narrow", 405, 1000], ["replace", 41449, 12], ["pause", 41467, 12],
    ["reorder", 41467, 12], ["client", 41467, 12], ["wide", 471647, 2],
  ]);
  let lower = 0;
  for (const { pairs } of data.cases) {
    assert.equal(pairs.length, 8);
    for (const [i, row] of pairs.entries()) {
      const [first, a, b, c, d] = row;
      assert.equal(row.length, 5);
      assert.equal(first, i % 2 === 0 ? "old" : "new");
      assert([a, b, c, d].every(n => Number.isSafeInteger(n) && n > 0 && n <= 30_000_000_000));
      assert(a <= b && c <= d);
      if (c < a) lower++;
    }
  }
  assert.equal(lower, 48);
});
