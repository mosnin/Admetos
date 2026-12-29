// Optional, offline browser checks and print export. Keep test tools outside product dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const body = await readFile(resolve(process.argv[2]));
const url = "http://localhost:42420/guide.html";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
const errors = [];
const accessibility = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 }, colorScheme: "light", offline: true,
    reducedMotion: "reduce", permissions: ["clipboard-read", "clipboard-write"],
  });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (e) => { if (e.type() === "error") errors.push(e.text().slice(0, 160)); });
  page.on("request", (r) => { if (/^https?:/.test(r.url()) && r.url() !== url) errors.push("Unexpected request"); });
  // Playwright fulfills a single synthetic origin from bytes. No HTTP server or connection is needed.
  await page.route(url, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body }));
  if (process.env.AXE_FILE) await page.addInitScript({ path: resolve(process.env.AXE_FILE) });
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  assert.deepEqual(errors, []);
  assert.equal(await page.locator("body.active").count(), 1);
  const text = (id) => page.locator("#" + id).textContent();
  const go = async (key) => {
    const anchor = page.locator('#chapters a[href="#' + key + '"]');
    if (!(await anchor.isVisible())) await page.locator("#menu").click();
    await anchor.click();
    assert.equal(await page.locator(".chapter.current").getAttribute("id"), key);
  };
  const audit = async () => {
    if (process.env.AXE_FILE) {
      const violations = await page.evaluate(async () => {
        const result = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
        return result.violations.map((r) => [r.id, r.nodes.length, r.nodes[0]?.target, r.nodes[0]?.failureSummary]);
      });
      if (violations.length) accessibility.push([await page.title(), violations]);
    }
  };
  const chapters = await page.locator("#chapters a").evaluateAll((items) => items.map((a) => a.hash.slice(1)));
  assert.equal(chapters.length, 48);
  assert(chapters.includes("gateway-decision"));
  assert(chapters.includes("assurance"));
  // All navigation, article cross-references and code controls must point at local resources.
  assert.deepEqual(await page.evaluate(() => {
    const problems = [];
    const ids = Array.from(document.querySelectorAll("[id]"), (n) => n.id);
    const { assets } = JSON.parse(document.getElementById("materials").textContent);
    if (new Set(ids).size !== ids.length) problems.push("duplicate id");
    for (const a of document.querySelectorAll('a[href^="#"]')) {
      const [id, file] = decodeURIComponent(a.hash.slice(1)).split("~");
      if (!ids.includes(id) || (id === "data" && file && !Object.hasOwn(assets, file))) problems.push(a.hash);
    }
    for (const button of document.querySelectorAll("[data-copy]")) {
      if (!ids.includes(button.dataset.copy)) problems.push(button.dataset.copy);
    }
    return problems;
  }), []);
  for (const chapter of ["assurance", "versions"]) {
    await go(chapter);
    const id = "webhooks--verify-one-delivery";
    await page.locator("#" + chapter + ' a[href="#' + id + '"]').click();
    await page.waitForFunction(id => document.activeElement?.id === id, id);
    assert.equal(await page.locator(".chapter.current").getAttribute("id"), "webhooks");
    assert.equal(await text(id), "Verify one delivery");
  }
  for (const width of [1440, 820, 390, 320]) {
    const dark = width === 390;
    await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
    await page.setViewportSize({ width, height: 900 });
    for (const chapter of chapters) {
      await go(chapter);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "Overflow at " + chapter + " / " + width);
      if (width === 1440 || dark) await audit();
    }
    console.log("Checked all chapters at", width);
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await go("project");
  const planCommand = "node create.mjs ../team-reports --template read --dry-run --json";
  assert.equal(await text("project-command"), planCommand);
  assert.match(await text("project-meaning"), /16 files/);
  await page.fill("#project-id", "accounts");
  assert.match(await text("project-meaning"), /platform service/);
  assert(await page.isDisabled("#project-copy"));
  await page.fill("#project-id", "ab-");
  assert.equal(await text("project-command"), "");
  await page.fill("#project-id", "a1");
  await page.selectOption("#project-template", "notes");
  assert.match(await text("project-meaning"), /35 files/);
  await page.fill("#project-pin", "sha256:01");
  assert(await page.isDisabled("#project-copy"));
  const digest = "sha256:" + "0a".repeat(32);
  await page.fill("#project-pin", digest);
  assert.equal(await text("project-command"), "node create.mjs ../a1 --template notes --expect " + digest + " --json");
  assert(await page.isEnabled("#project-copy"));
  await page.fill("#project-id", "a".repeat(40));
  assert.equal(await page.inputValue("#project-pin"), "");
  assert.match(await text("project-command"), /--dry-run/);
  await page.fill("#project-id", "a".repeat(41));
  assert(await page.isDisabled("#project-copy"));
  await page.fill("#project-id", "team-reports");
  await page.fill("#project-pin", digest);
  await page.selectOption("#project-template", "read");
  assert.equal(await text("project-command"), planCommand);
  await go("pull-checks");
  assert.match(await text("pull-bars"), /120,046.*142/);
  assert.match(await text("pull-result"), /119,904 fewer/);
  await page.selectOption("#pull-case", "later");
  assert.match(await text("pull-result"), /51 more/);
  await page.selectOption("#pull-case", "broad");
  await page.selectOption("#pull-pair", "unguardedWithoutIndex noIndex");
  assert.match(await text("pull-bars"), /5,088,619.*26,141/);
  await page.selectOption("#pull-pair", "original current");
  await page.selectOption("#pull-metric", "envelopeBytes");
  await page.selectOption("#pull-case", "large");
  assert.match(await text("pull-bars"), /32,909,892.*65,818/);
  await page.selectOption("#pull-case", "empty");
  assert.match(await text("pull-result"), /Equal/);
  assert.equal(await page.locator("#pull-case option").count(), 30);
  await go("lab");
  assert.equal(await text("home"), "v1/735204");
  for (let depth = 13; depth <= 24; depth++) {
    await page.click("#split");
    assert.equal(await text("home"), "v1/735204");
    assert.equal(await text("prefix"), depth + " bits");
  }
  assert(await page.locator("#split").isDisabled());
  for (let i = 0; i < 12; i++) await page.click("#merge");
  assert.equal(await text("revision"), "25");
  assert.equal(await text("groups"), "4,096");
  for (const example of [6, 7]) {
    await page.click('[data-vector="' + example + '"]');
    assert.equal(await text("home"), "v1/2960cf");
  }
  await page.fill("#urn", "bad");
  assert(await page.locator("#split").isDisabled());
  await page.click("#reset");
  await page.selectOption("#depth", "0");
  assert.equal(await text("groups"), "1");
  await page.selectOption("#workload", "5");
  assert.match(await text("survey-stats"), /Fits/);
  await page.selectOption("#workload", "hot");
  assert.match(await text("survey-stats"), /Hold/);
  await page.selectOption("#workload", "weighted");
  assert.match(await text("survey-stats"), /Review/);
  await page.selectOption("#level", "12");
  assert.match(await text("census-summary"), /245,818/);
  await page.selectOption("#level", "24");
  assert.match(await text("census-summary"), /104 profiles/);
  await page.keyboard.press("Tab");
  assert.equal(await text("map-outcome"), "Review 6,501 groups. The peaks are 244,299 profiles and 2,499,995 units.");
  for (const [key, expected] of Object.entries({within:"1,691", profiles:"1,011", activity:"862", both:"532"})) {
    assert.equal(await text(key + "-count"), expected);
  }
  assert.equal(await text("group-number"), "Group 0 · 000000000000");
  assert.match(await text("group-detail"), /Activity only. Both children fit/);
  assert.match(await text("group-loads"), /122,127 profiles · 1,326,787 units/);
  const slider = page.locator("#map-index");
  await slider.press("ArrowRight");
  await slider.press("ArrowDown");
  assert.equal(await slider.inputValue(), "65");
  await slider.press("ArrowUp");
  assert.equal(await slider.inputValue(), "1");
  await slider.press("End");
  assert.equal(await text("group-number"), "Group 4,095 · 111111111111");
  await page.locator("#map-grid").click({position:{x:1, y:1}});
  assert.equal(await slider.inputValue(), "0");
  for (const [i, name] of ["Within limits", "Profiles only", "Activity only", "Both exceeded"].entries()) {
    await page.click('[data-kind="' + i + '"]');
    assert((await text("group-detail")).startsWith(name));
  }
  const preset = (key) => page.click('[data-limits="' + key + '"]');
  await preset("equal");
  assert.match(await text("map-outcome"), /5,639 groups.*244,300 profiles and 244,300 units/);
  assert(await page.locator('[data-kind="3"]').isDisabled());
  await preset("activity");
  assert.match(await text("map-outcome"), /5,490 groups.*245,818 profiles and 2,499,995 units/);
  await preset("room");
  assert.match(await text("map-outcome"), /Keep 4,096 groups/);
  await preset("deep");
  assert.match(await text("map-outcome"), /Hold. 1,646 children.*9,838 groups.*split budget/);
  await page.fill("#busy-weight", "0");
  assert(await page.locator("#map-result").isHidden());
  await page.fill("#busy-weight", "1.5");
  assert(await page.locator("#map-result").isHidden());
  await preset("joint");
  assert(await page.locator("#map-result").isVisible());
  await page.fill("#profile-cap", "125000");
  assert.match(await text("map-outcome"), /Review 8,192 groups/);
  await preset("joint");
  assert.equal(await text("roll-active"), "4,096");
  assert.equal(await text("roll-excess"), "1,199");
  assert.match(await text("roll-status"), /8,192/);
  await page.click('[data-ramp="0,2048"]');
  assert.equal(await text("roll-excess"), "1,206");
  await page.locator("#roll-east").press("End");
  assert.equal(await text("roll-excess"), "0");
  assert.match(await text("roll-summary"), /8,192/);
  await page.selectOption("#roll-mode", "overlap");
  assert.equal(await text("roll-active"), "8,192");
  assert.equal(await text("roll-excess"), "4,096");
  assert.match(await text("roll-status"), /12,288/);
  await page.selectOption("#roll-mode", "first");
  assert.match(await text("roll-status"), /4,096/);
  await page.selectOption("#roll-mode", "second");
  assert.match(await text("roll-status"), /6,144/);
  await page.click('[data-ramp="0,0"]');
  assert.equal(await text("roll-excess"), "0");
  assert.match(await text("roll-status"), /4,096/);
  await go("ranges");
  const sample = values => page.locator('[data-split="' + values + '"]').click();
  assert.equal(await text("interval-peak"), "104 → 13");
  assert.equal(await text("interval-used"), "8");
  assert.equal(await text("interval-moved"), "104");
  assert.equal(await text("interval-copies"), "312");
  await page.locator("#interval-inspect").press("Home");
  assert.match(await text("interval-selection"), /Profile 102339493 .+Proposed writer 1 holds 13/);
  await page.locator("#interval-inspect").press("End");
  assert.match(await text("interval-selection"), /Proposed writer 8 holds 13/);
  await page.locator("#interval-plot").click({position:{x:1,y:8}});
  assert.equal(await text("interval-number"), "1 of 104");
  await sample("1,8,103,equal");
  assert.equal(await text("interval-peak"), "104 → 104");
  assert.equal(await text("interval-moved"), "0");
  assert.match(await text("interval-result"), /at least 104 records/);
  await page.locator("#interval-budget").press("End");
  assert.equal(await text("interval-peak"), "104 → 13");
  await sample("4,8,26,busy");
  assert.equal(await text("interval-peak"), "92 → 26");
  assert.equal(await text("interval-moved"), "26");
  assert.equal(await text("interval-copies"), "52");
  assert.equal(await text("interval-used"), "7");
  assert.match(await text("interval-result"), /lowest possible peak is 24/);
  await sample("1,8,104,one");
  assert.equal(await text("interval-peak"), "167 → 64");
  assert.match(await text("interval-result"), /single key exceeds/);
  await page.locator("#interval-slots").press("Home");
  assert.equal(await text("interval-used"), "1");
  await page.selectOption("#interval-writers","8");
  assert.equal(await text("interval-ceiling"), "8");
  assert.equal(await text("interval-used"), "8");
  await page.selectOption("#interval-workload","equal");
  assert.equal(await text("interval-peak"), "13 → 13");
  assert.equal(await text("move-peak"),"2,598,730");
  assert.equal(await text("move-max"),"125,001,979");
  assert.equal(await text("move-replaced"),"512");
  assert.match(await text("move-chart"),/997,101,238/);
  await page.locator("#move-index").press("ArrowLeft");
  assert.equal(await text("move-peak"),"2,598,858");
  assert.equal(await text("move-used"),"4,607");
  await page.selectOption("#move-series","equal");
  await page.selectOption("#move-limit","8192");
  assert.equal(await text("move-peak"), "122,909");
  await page.selectOption("#move-series","dense");
  assert.equal(await text("move-peak"),"31,202,606");
  assert.equal(await text("move-max"),"125,387,777");
  await page.selectOption("#move-limit","4097");
  assert.equal(await text("move-peak"),"31,341,606");
  await page.locator("#move-index").press("Home");
  assert.equal(await text("move-max"),"0");
  assert.equal(await text("move-peak"),"31,352,419");
  assert.equal(await text("move-replaced"),"0");
  await go("directory");
  // Check both recorded assignments and all 60 views of the measured service runs.
  const contacts = await page.evaluate(() => {
    const { assets } = JSON.parse(document.getElementById("materials").textContent);
    return ["five","million","billion"].map(name => [name, JSON.parse(assets["evidence/locality-"+name+"-independent.json"])]);
  });
  for (const [size, report] of contacts) {
    await page.selectOption("#contacts-size", size);
    for (const plan of report.assignments) {
      await page.selectOption("#contacts-depth", String(plan.depth));
      assert.equal(await text("contacts-count"), (report.profiles * 2).toLocaleString("en-US"));
      const local = await page.locator("#contacts-bars .bar-value").allTextContents();
      assert.deepEqual(local, [plan.identity, plan.greedy, plan.optimum].map(v => v.toLocaleString("en-US")));
      assert.equal(await text("contacts-moved"), plan.moved.toLocaleString("en-US"));
      assert.equal(await text("contacts-steps"), plan.steps.toLocaleString("en-US"));
      assert.equal(await page.locator("#contacts-evidence").getAttribute("href"), "#data~evidence/locality-"+size+"-independent.json");
    }
  }
  for (const key of ["five-0","people-0","people-6","people-12","agent-12"]) {
    await page.selectOption("#grouping-case", key);
    for (const delay of ["0","8"]) {
      await page.selectOption("#grouping-delay", delay);
      for (const field of ["envelopes","elapsedMs","tail","group","wait","bytes"]) {
        await page.selectOption("#grouping-measure", field);
        const sample = await page.locator("#grouping-bars .bar-value").allTextContents();
        assert.equal(sample.length, 3);
        assert(sample.every(v => /^[0-9,.]+( ms)?$/.test(v)));
        if (key==="agent-12" && delay==="8") {
          if (field==="envelopes") assert.deepEqual(sample, ["256","256","8"]);
          if (field==="bytes") assert.deepEqual(sample, ["118,016","156,416","119,712"]);
          assert.match(await text("grouping-summary"), /11 of 12 paired/);
        }
      }
    }
  }
  await page.selectOption("#contacts-depth","12");
  await page.selectOption("#grouping-measure","envelopes");
  await go("gate-pair");
  for (const [key, outcome, note] of [
    ["none", /cannot survive/, /gap means/],
    ["left", /change sides/, /850 units/],
    ["right", /change sides/, /842 units/],
    ["both", /same rows/, /gap means/],
  ]) {
    await page.selectOption("#pair-spare",key);
    assert.match(await text("pair-outcome"),outcome);
    assert.match(await text("pair-change"),note);
    assert.equal(await page.locator("#pair-chart .pair-row").count(),4);
    if (key==="none") assert.match(await text("pair-chart"),/Gap of 421.*Gap of 425/);
    if (key==="both") assert.match(await text("pair-chart"),/Fixed rows.*484,559,360.*491,520,000.*Fits/);
  }
  await page.selectOption("#pair-spare","left");
  for (const [n,re] of [["",/whole number/],["485550591",/cannot survive/],["485550592",/change sides/],
    ["491520000",/change sides/],["491520001",/cannot survive/],["488039680",/change sides/]]) {
    await page.fill("#pair-target",n);
    assert.match(await text("pair-outcome"),re);
  }
  await go("demand");
  for (const [key, expected] of Object.entries({
    pairs: ["2","2","2","2"], tenant: ["2","3","2","3"], cell: ["2","2","3","3"],
    five: ["1","1","1","1"], compressed: ["1,000","1,000","200","1,000"],
  })) {
    await page.selectOption("#demand-case", key);
    assert.deepEqual(await Promise.all(["total","org","cell","min"].map(k => text("demand-" + k))), expected);
    if (key === "pairs") assert.match(await text("demand-shares"), /A0A1B0.*A0A1B0/);
    if (key === "compressed") assert.match(await text("demand-shares"), /1,000,000 units in 100 rows/);
    if (expected[3] === "3") {
      assert.match(await text("demand-result"), /Short by 1 gate/);
      await page.selectOption("#demand-available","3");
      assert.match(await text("demand-result"), /Fits on 3 gates/);
    }
    await page.selectOption("#demand-available","0");
    assert.equal(await text("demand-shares"), "");
    assert.match(await text("demand-result"), /No distribution/);
  }
  await page.selectOption("#demand-case","pairs");
  await go("first-read");
  assert.equal(await page.locator("#read-case option").count(), 16);
  const readCases = await page.evaluate(() => {
    const { assets } = JSON.parse(document.getElementById("materials").textContent);
    return JSON.parse(assets["evidence/first-read.json"]).cases;
  });
  for (const [key, http, outcome, hits, value] of readCases) {
    await page.selectOption("#read-case", key);
    assert.equal(await text("read-http"), String(http));
    assert.equal(await text("read-outcome"), outcome);
    assert.equal(await text("read-rows"), String(hits));
    assert.equal(await text("read-version"), String(value ?? "None"));
    assert((await text("read-explanation")).length > 32);
    if (key === "other job") assert.match(await text("read-explanation"), /3183.*5305.*6,461,956/);
  }
  await page.selectOption("#read-case", "withdrawal before capture");
  await go("attachments");
  assert.equal(await text("att-parts"), "1 / 640");
  assert.equal(await text("att-requests"), "6");
  assert.match(await text("att-finding"),/Send 8 MiB/);
  const attachment = await page.evaluate(() => {
    const {assets} = JSON.parse(document.getElementById("materials").textContent);
    const input = id => document.getElementById("att-"+id);
    const select = (id,v) => {
      input(id).value=v;
      input(id).dispatchEvent(new Event("change"));
    };
    const rows=[];
    for (const choice of [...input("source").options]) {
      select("source",choice.value);
      if(input("case").disabled!==(input("case").length===1)) throw Error("Inactive case");
      for(const trial of [...input("case").options]) {
        select("case",trial.value);
        rows.push({bytes:Number(choice.value),index:Number(trial.value),
          data:["parts","calls","requests","checks"].map(k=>input(k).textContent),
          sent:[...input("map").children].flatMap((cell,k)=>cell.className==="att-gap"?[k+1]:[]),
          caption:input("detail").textContent});
      }
    }
    return {rows,raw:JSON.parse(assets["evidence/attachment-node24.json"]).runs};
  });
  assert.equal(attachment.rows.length,32);
  assert.deepEqual(attachment.rows.map(x=>x.index),Array.from({length:32},(_,i)=>i));
  for(const {bytes,index,data,sent,caption} of attachment.rows) {
    const row=attachment.raw[index];
    assert.equal(bytes,row.bytes);
    assert.deepEqual(data,[row.counts.parts+" / "+row.n, String(row.calls),
      String(Object.values(row.counts).reduce((a,b)=>a+b)), row.metrics.checks.toLocaleString("en-US")]);
    const all=Array.from({length:row.n},(_,i)=>i+1);
    assert.deepEqual(sent,({none:all,first:[1],last:[row.n],all:[],alternate:all.filter(n=>n%2===0)})[row.prior]);
    assert.equal(caption.includes("went missing"), row.loss!=="none");
  }
  await go("meter");
  assert.equal(await text("meter-waiting"),"499,700");
  const meterComparison = await page.evaluate(() => {
    const {assets}=JSON.parse(document.getElementById("materials").textContent);
    const rows=[];
    const select=document.getElementById("meter-jobs");
    for(const opt of [...select.options]) {
      select.value=opt.value;
      select.dispatchEvent(new Event("change"));
      for(const b of document.querySelectorAll(".meter-line")) {
        b.click();
        if(!b.matches('[aria-pressed="true"]') || document.querySelectorAll('.meter-line[aria-pressed="true"]').length!==1)
          throw Error("Missing meter selection");
        rows.push({shape:b.dataset.shape,jobs:Number(opt.value),
          now:b.children[1].textContent,finish:b.children[2].textContent,
          stats:["orgs","apps","waiting","delay"].map(k=>document.getElementById("meter-"+k).textContent)});
      }
    }
    document.querySelector('.meter-line[data-shape="skew"]').click();
    return {rows,raw:JSON.parse(assets["evidence/meter-load-node24.json"]).runs};
  });
  const meterTime = label => {
    if(label==="<1 ms") return 0.5;
    assert.match(label,/^\d+(?:\.\d+)? (h|m|s|ms)( \d+(?:\.\d+)? (m|s))*$/);
    return [...label.matchAll(/([\d.]+) (ms|s|m|h)/g)].reduce(
      (total,[,n,unit])=>total+Number(n)*({h:3600000,m:60000,s:1000,ms:1})[unit],0);
  };
  assert.equal(meterComparison.rows.length,28);
  assert.equal(new Set(meterComparison.rows.map(({jobs,shape})=>jobs+shape)).size,28);
  for (const {shape,jobs,now,finish,stats} of meterComparison.rows) {
    const r=meterComparison.raw.find(row=>row.shape===shape && row.jobs===jobs);
    assert.equal(now,r.burst.toLocaleString("en-US"));
    assert.equal(meterTime(finish),r.finish);
    assert.deepEqual(stats.slice(0,3),[r.keys-r.pairs,r.pairs,jobs-r.burst].map(n=>n.toLocaleString("en-US")));
    const mean=r.totalTime/jobs;
    assert.equal(stats[3]==="<1 ms",mean>0 && mean<1);
    assert(Math.abs(meterTime(stats[3])-mean) <= (mean>=60000?500:0.5));
  }
  await go("reads");
  assert.equal(await page.locator("#gr-case option").count(),31);
  assert.equal(await page.locator("#gr-case").inputValue(),"one-128-128-none");
  assert.equal(await page.locator("#gr-size").inputValue(),"32");
  assert.match(await text("gr-finding"), /128 loads fell to 4.*8\.8%/);
  await page.selectOption("#gr-case","deny");
  assert(await page.locator("#gr-size").isDisabled());
  assert.match(await text("gr-finding"),/three agents receive a refusal/);
  await page.selectOption("#gr-case","one-128-128-none");
  await page.selectOption("#gr-size","32");
  // Visit the complete cross product. Calculate expectations from raw records outside the reader.
  const groups = await page.evaluate(() => {
    const { assets } = JSON.parse(document.getElementById("materials").textContent);
    const get = (id) => document.getElementById(id);
    const choose = (id,x) => {
      get(id).value = x;
      get(id).dispatchEvent(new Event("change"));
    };
    const options = (id) => [...get(id).options].map(o => o.value);
    const bars = (id) => [...get(id).querySelectorAll(".bar-value")].map(e => e.textContent);
    const work = [], elapsed = [];
    for (const name of options("gr-case")) {
      choose("gr-case",name);
      for (const size of options("gr-size")) {
        choose("gr-size",size);
        const info = ["transactions","loads","bytes","ok"].map(k => get("gr-"+k).textContent);
        work.push({ name, size:Number(size), info, counts:bars("gr-graph"), note:get("gr-impact").textContent });
      }
    }
    for (const system of options("gt-system")) for (const n of options("gt-n"))
      for (const width of options("gt-width")) for (const measure of options("gt-measure")) {
        for (const [id,x] of Object.entries({system,n,width,measure})) choose("gt-"+id,x);
        elapsed.push({system,n:Number(n),width:Number(width),measure,counts:bars("gt-bars")});
      }
    return {work,elapsed,records:Object.fromEntries(Object.entries(assets)
      .filter(([k]) => /^evidence\/group-(controlled|elapsed)-node(22|24)\.json$/.test(k))
      .map(([k,v]) => [k,JSON.parse(v).rows]))};
  });
  assert.equal(groups.work.length,49);
  assert.equal(groups.elapsed.length,72);
  const observations = groups.records["evidence/group-controlled-node24.json"].sqlite;
  const formatGets = n => n.toLocaleString("en-US");
  for (const row of observations.filter(c => c.size)) {
    const name = row.gate?"gate":row.queue?"queue":["none","later"].includes(row.change)
      ? [row.pattern,row.n,row.step,row.change].join("-") : row.change;
    const display = groups.work.find(c => c.name===name && c.size===row.size);
    assert.deepEqual(display.info,[row.transactions,row.loads,row.sourceBytes,row.replies.ok??0].map(formatGets));
    const direct = observations.find(c => !c.size && c.pattern===row.pattern &&
      c.n===row.n && c.step===row.step && c.change===row.change);
    assert.deepEqual(display.counts,[direct,row].filter(Boolean).map(c => formatGets(c.gets)+" gets"));
    assert(display.note.includes(formatGets(row.authorizations)+" initial"));
    if (row.change==="later") assert.match(display.note,/second wave observed/);
  }
  for (const {system,n,width,measure,counts} of groups.elapsed) {
    const [node,db] = system.split("-");
    const sample = groups.records["evidence/group-elapsed-node"+node+".json"][db];
    assert.deepEqual(counts,[[0,0],[32,0],[8,2],[32,2],[32,8]].map(([limit,ms]) => {
      const series = sample.filter(c => c.n===n && c.width===width && c.size===limit && c.wait===ms)
        .flatMap(c => c[{last:"micros",tail:"durations",loads:"loads"}[measure]]).sort((a,b) => a-b);
      assert.equal(series.length,measure==="tail"?n*10:10);
      const mid = series.length/2;
      const v = measure==="tail" ? series[Math.ceil(0.95*series.length)-1] : (series[mid-1]+series[mid])/2;
      return measure==="loads" ? formatGets(v) : (v/1000).toFixed(1)+" ms";
    }));
  }
  await go("transfer");
  assert(await page.locator("#writer-back").isDisabled());
  for (const [step,source,left,right] of [
    [1,"Stopped","Sealed","Sealed"], [2,"Active","Sealed","Sealed"], [3,"Active","Seeded","Seeded"],
    [4,"Stopped","Seeded","Seeded"], [5,"Stopped","Sealed","Sealed"], [6,"Committed","Sealed","Sealed"],
    [7,"Unreachable","Sealed","Sealed"], [8,"Committed","Sealed","Open"], [9,"Committed","Open","Open"],
  ]) {
    assert.equal(await text("writer-step"),step+" of 9");
    assert.deepEqual(await page.locator(".writer-files dd").allTextContents(),[source,left,right]);
    assert((await text("writer-explain")).length>65);
    if (step===7) assert.match(await text("writer-next"),/closed/);
    if (step<9) await page.locator("#writer-forward").click();
  }
  assert(await page.locator("#writer-forward").isDisabled());
  await page.locator("#writer-back").click();
  assert.equal(await text("writer-step"),"8 of 9");
  await page.selectOption("#writer-stage","0");
  assert.equal(await text("writer-step"),"1 of 9");
  assert.equal(await text("wc-total"),"173,188,708");
  assert.equal(await text("wc-sent"),"3,841");
  assert.equal(await text("wc-left"),"959");
  assert.equal(await text("wc-right"),"961");
  assert.match(await text("wc-scenario"),/9\.61 s/);
  await page.selectOption("#wc-links","serial");
  assert.match(await text("wc-scenario"),/19\.2 s/);
  for (const entry of ["","-1","2.5","5001"]) {
    await page.fill("#wc-delay",entry);
    assert.equal(await page.locator("#wc-delay").getAttribute("aria-invalid"),"true");
    assert.match(await text("wc-scenario"),/whole number/);
  }
  await page.fill("#wc-delay","0");
  assert.match(await text("wc-scenario"),/take 0 s/);
  await page.fill("#wc-delay","10");
  await page.selectOption("#wc-links","parallel");
  const measuredCases = await page.evaluate(() => {
    const { assets } = JSON.parse(document.getElementById("materials").textContent);
    return ["small","peak","grouped","grouped-peak"].flatMap(name => {
      const trials = JSON.parse(assets["evidence/transfer-"+name+"-node24.json"]).outcomes;
      return trials.map(row => {
        const bytes = phase => Object.values(phase.wires).reduce((n,w) => n+w.reply+w.request,0);
        return { sample:row.profiles+"-"+row.trace, method:(row.seed ? row.strategy ?? "compare" : "cold")+"-"+row.width,
          cost:[row.initial ? bytes(row.costs.seed) : 0,bytes(row.costs.copy)],
          sent:Object.values(row.final).reduce((n,w) => n+w.sentRows,0) };
      });
    });
  });
  assert.equal(measuredCases.length,29);
  for (const { sample,method,cost,sent } of measuredCases) {
    await page.selectOption("#wc-case",sample);
    await page.selectOption("#wc-method",method);
    assert.deepEqual(await page.locator("#wc-bars .bar-value").allTextContents(),cost.map(n => n.toLocaleString("en-US")+" B"));
    assert.equal(await text("wc-total"),(cost[0]+cost[1]).toLocaleString("en-US"));
    assert.equal(await text("wc-sent"),sent.toLocaleString("en-US"));
  }
  await page.selectOption("#wc-case","245818-spread");
  await page.selectOption("#wc-method","reuse-512");
  await go("registration");
  assert.equal(await page.locator("#setup-case option").count(), 12);
  assert.equal(await text("setup-observed"), "active");
  for (const [key, answer, inspection] of [
    ["reply", "204", "active"], ["request", "204", "prepared"],
    ["normal", "204"], ["expired"], ["retired"], ["lost_initial"], ["local"], ["narrow"], ["reinstall"],
    ["lost", "401"], ["before", "401 → 204"], ["after", "204"],
  ]) {
    await page.selectOption("#setup-case", key);
    assert.equal(await text("setup-observed"), inspection ?? "—");
    assert.equal(await text("setup-answers"), answer ?? "None");
    assert.equal(await text("setup-commits"), answer?.includes("204") ? "1" : "0");
    assert.equal(await text("setup-route"), ["before", "lost", "after"].includes(key) ? "Immediate" : "Staged");
    assert((await text("setup-meaning")).length > 40);
  }
  await page.selectOption("#setup-case", "reply");
  assert.equal(await page.locator("#key-case option").count(), 5);
  for (const size of ["1", "2", "8", "32", "50"]) {
    await page.selectOption("#key-case", size);
    assert.deepEqual(await page.locator("#key-bars .bar-value").allTextContents(), ["1", size]);
    assert.equal(await text("key-reads"), size);
    assert.equal(await text("key-tx"), size);
    assert.equal(await text("key-work"), "1");
  }
  await go("verification");
  for (const history of ["0", "50000"]) {
    await page.selectOption("#replace-history", history);
    for (const old of [0, 1, 2, 8, 25, 49, 50]) {
      await page.selectOption("#replace-count", String(old));
      assert.equal(await text("replace-state"), old ? "active" : "prepared");
      assert.equal(await text("replace-live"), String(old ? 51-old : 50));
      assert.equal(await text("replace-reads"), String(106+old));
      assert.equal(await text("replace-writes"), String(old ? 7+2*old : 0));
      assert((await text("replace-summary")).length > 40);
    }
  }
  await go("webhooks");
  assert.equal(await page.locator("#hook-case option").count(), 17);
  const hookValues = () => page.locator("#hook-bars .bar-value").allTextContents();
  assert.deepEqual(await hookValues(), ["4,098", "4,098", "8", "8"]);
  assert.equal(await text("hook-sent"), "1");
  await page.selectOption("#hook-cost", "bytes");
  assert.deepEqual(await hookValues(), ["681,503", "172", "172", "172"]);
  await page.selectOption("#hook-cost", "attempts");
  assert.deepEqual(await hookValues(), ["1", "2", "1", "1"]);
  await page.selectOption("#hook-case", "final");
  assert.deepEqual(await hookValues(), ["1", "2", "2", "1"]);
  assert.equal(await text("hook-sent"), "3");
  await page.selectOption("#hook-cost", "candidates");
  assert.deepEqual(await hookValues(), ["4,101", "4", "4", "4"]);
  await page.selectOption("#hook-case", "gone");
  await page.selectOption("#hook-cost", "rowsRead");
  assert.deepEqual(await hookValues(), Array(4).fill("No query"));
  for (const option of await page.locator("#hook-case option").evaluateAll(items=>items.map(o=>o.value))) {
    await page.selectOption("#hook-case", option);
    assert((await text("hook-summary")).length > 30);
  }
  await page.selectOption("#hook-case","sparse");
  const workloads = page.locator("#slot-case option");
  assert.equal(await workloads.count(),32);
  const slotValues = () => page.locator("#slot-bars .bar-value").allTextContents();
  assert.deepEqual(await slotValues(), ["4,096","4,096","11"]);
  await page.selectOption("#slot-cost","written");
  assert.deepEqual(await slotValues(), ["6,144","10,240","5,131"]);
  await page.selectOption("#slot-case","18");
  await page.selectOption("#slot-cost","waiting");
  assert.deepEqual(await slotValues(),["10,001","10,001","10,000"]);
  assert.equal(await text("slot-dead"),"1");
  await page.selectOption("#slot-case","27");
  await page.selectOption("#slot-cost","active");
  assert.deepEqual(await slotValues(),["0","0","1"]);
  await page.selectOption("#slot-cost","sends");
  await page.selectOption("#slot-case","16");
  assert.deepEqual(await slotValues(),["3","3","1"]);
  for (const option of await workloads.evaluateAll(items=>items.map(o=>o.value))) {
    await page.selectOption("#slot-case",option);
    assert((await text("slot-summary")).length>30);
  }
  await page.selectOption("#slot-case","15");
  await page.selectOption("#slot-cost","calls");
  await go("residents");
  assert.equal(await page.locator("#turn-stop option").count(), 6);
  for (const [row, at, reads, effect, old] of [
    ["model", 0, 0, "absent", 2], ["claim", 1, 0, "indeterminate", 2],
    ["transport", 2, 1, "indeterminate"], ["reply", 3, 1, "indeterminate", 2],
    ["two successors", 3, 1, "indeterminate", 3], ["recorded", 4, 1, "done"],
  ]) {
    await page.selectOption("#turn-stop", row);
    assert.equal(await text("turn-effect"), effect);
    assert.equal(await text("turn-reads"), String(reads));
    assert.equal(await text("turn-count"), "1");
    assert.equal(await text("turn-shown"), "0");
    assert.equal(await page.locator("#turn-steps li.passed").count(), at);
    assert.equal(await page.locator("#turn-steps [aria-current=step]").count(), 1);
    assert((await text("turn-control")).includes(old ? old + " turns" : "revised host only"));
  }
  await page.selectOption("#turn-stop", "two successors");
  await go("adoption");
  assert.equal(await page.locator("#catalog-source option").count(), 11);
  const catalogs = await page.evaluate(() => {
    const { assets } = JSON.parse(document.getElementById("materials").textContent);
    return JSON.parse(assets["evidence/adoption-node24.json"]).trials;
  });
  for (const r of catalogs) {
    await page.selectOption("#catalog-source", r.name);
    const totals = await Promise.all(["declared", "listed", "remaining", "outputs"].map(k => text("catalog-" + k)));
    assert.deepEqual(totals.map(Number), [r.declared, r.listed, r.declared-r.listed, r.listed-r.missingOutput]);
    assert.equal(await text("catalog-gap"), r.coverage === "view" ? "Unobserved" : "Unlisted");
    const why = await text("catalog-explanation");
    assert(why.length > 45);
    if (r.listed < r.declared) assert.match(why, /cannot establish/);
    if (r.needs.inputShape) assert.match(why, /extra fields/);
    if (r.missingOutput) assert.match(why, /older readers/);
  }
  await page.selectOption("#catalog-source", "messaging-person");
  await go("operations");
  const saves = await page.evaluate(() => {
    const { assets } = JSON.parse(document.getElementById("materials").textContent);
    return JSON.parse(assets["evidence/interruptions-node24.json"]).observations;
  });
  assert.equal(saves.length, 38);
  assert.equal(await page.locator("#save-step option").count(), 8);
  assert.match(await text("save-later"), /then reached the product/);
  for (const r of saves) {
    await page.selectOption("#save-step", r.point);
    await page.selectOption("#save-fault", r.fault);
    const values = await Promise.all(["sends", "versions", "accepted", "fanouts"].map(key => text("save-" + key)));
    assert.deepEqual(values, ["1", r.final === "match" ? "1" : "0", String(r.accepted), String(r.fanouts)]);
    if (r.fault === "late") assert.match(await text("save-initial"), /found nothing/);
    if (r.accepted === 2) assert.match(await text("save-delivery"), /one fan-out/i);
  }
  await go("metrics");
  const peak = async () => Promise.all(["now", "peak", "high", "busy"].map(s => text("pressure-" + s)));
  for (const [order, expected] of Object.entries({
    ABa: "1220", AaB: "1110", AABa: "1221", "AB?ab": "0230", "": "0000",
  })) {
    await page.selectOption("#pressure-order", order);
    assert.equal((await peak()).join(""), expected);
  }
  const step = name => page.locator('#pressure-lab [data-step="' + name + '"]');
  assert(await step("a").isDisabled());
  for (const action of "AB?AAab") await step(action).click();
  assert(await step("A").isDisabled());
  assert.equal((await peak()).join(""), "0232");
  await step("back").click();
  assert.equal((await peak()).join(""), "1232");
  assert(await step("b").isEnabled());
  assert.match(await text("pressure-reading"), /overlapped/);
  await page.selectOption("#pressure-order", "ABa");
  await go("web");
  assert.equal(await text("web-home"),"v1/956829");
  const events = { active: "111", local: "011", delivered: "001", repeated: "001",
    early: "001", missed: "111", expired: "000", withdrawn: "000" };
  assert.equal(await page.locator("#web-event option").count(), Object.keys(events).length);
  for (const [event, access] of Object.entries(events)) {
    await page.selectOption("#web-event", event);
    assert.deepEqual(await page.locator("#web-browsers strong").allTextContents(),
      [...access].map(s => s === "1" ? "Allowed" : "Closed"));
    assert.equal(await text("web-count"), [...access].filter(s => s === "1").length + " of 3 allowed.");
    assert((await text("web-explanation")).length > 50);
  }
  await page.selectOption("#web-event", "delivered");
  await go("portability");
  assert.equal(await page.locator("#transfer-profile option").count(),104);
  assert.equal(await page.locator("#transfer-paths path").count(),104);
  assert.equal(await text("transfer-homes"),"1 → 104");
  assert.equal(await text("transfer-from"),"Home 198,738");
  assert.equal(await text("transfer-to"),"Home 7,996,149");
  assert.equal(await text("transfer-groups"),"1 → 101");
  assert.equal(await text("transfer-peak"),"104 → 2");
  assert.match(await text("transfer-result"),/540293269 reaches group 1,952.*56033243/);
  await page.selectOption("#transfer-profile","46");
  assert.equal(await text("transfer-to"),"Home 7,996,530");
  await page.selectOption("#transfer-prefix","4");
  assert.equal(await text("transfer-peak"),"104 → 10");
  await page.selectOption("#transfer-prefix","16");
  assert.equal(await text("transfer-peak"),"104 → 1");
  await page.selectOption("#transfer-prefix","24");
  assert.equal(await text("transfer-groups"),"1 → 104");
  assert.match(await text("transfer-result"),/only profile/);
  await page.selectOption("#transfer-prefix","0");
  assert.equal(await text("transfer-peak"),"104 → 104");
  assert.match(await text("transfer-result"),/103 other profiles/);
  await go("contraction");
  assert.equal(await text("join-paid"),"207,734");
  assert.equal(await text("join-live"),"4");
  assert.equal(await text("join-wait"),"165");
  assert.equal(await page.locator("#join-layout .live").count(),4);
  await page.click('[data-return="620296"]');
  assert.match(await text("join-result"),/1 more byte\./);
  await page.locator("#join-budget").press("ArrowRight");
  assert.equal(await text("join-live"),"1");
  assert.equal(await text("join-paid"),"620,297");
  assert.equal(await text("join-records"),"312");
  assert.equal(await text("join-wait"),"281");
  await page.selectOption("#join-undo","reverse");
  assert.equal(await text("join-wait"),"563");
  await page.locator("#join-horizon").press("End");
  assert.match(await text("join-result"),/less/);
  await page.selectOption("#join-limit","26");
  assert.equal(await text("join-live"),"4");
  assert.match(await text("join-result"),/26-key ceiling/);
  await page.click('[data-return="0"]');
  assert.equal(await text("join-live"),"8");
  assert.equal(await text("join-wait"),"—");
  await go("history");
  const curve = (key) => page.locator('[data-curve="' + key + '"]');
  assert.equal(await text("price-required"), "5,639");
  assert.equal(await text("price-live"), "6,501");
  assert.match(await text("price-summary"), /285,322 fewer/);
  await curve("immediate").click();
  assert.equal(await text("price-live"), "5,639");
  assert.equal(await text("price-changes"), "862");
  await page.locator("#price-index").press("Home");
  assert.equal(await text("price-time"), "00:00");
  assert.equal(await text("price-live"), "6,501");
  await page.locator("#price-plot").click({position:{x:5,y:5}});
  await page.locator("#price-index").press("End");
  assert.equal(await text("price-time"), "23:45");
  await curve("delayed").click();
  for (const [name, cost] of [["steady", "636,025"], ["rotating", "812,539"], ["short", "562,755"],
      ["gap", "696,365"], ["expansion", "513,500"]]) {
    await page.selectOption("#series-choice", name);
    assert.equal(await curve("delayed").locator("strong").textContent(), cost);
  }
  assert.equal(await text("price-live"), "1");
  await curve("growOnly").click();
  assert.equal(await text("price-live"), "6,501");
  await curve("hindsight").click();
  assert.equal(await text("price-live"), "1");
  await page.fill("#rent-price", "0");
  assert(await page.locator("#price-output").isHidden());
  await page.fill("#rent-price", "2.2");
  assert(await page.locator("#price-output").isHidden());
  await page.fill("#rent-price", "9");
  assert.match(await text("price-summary"), /same/);
  await page.fill("#retire-price", "9999");
  await page.fill("#open-price", "9999");
  await page.fill("#rent-price", "9999");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.click("#price-default");
  await page.selectOption("#series-choice", "alternating");
  assert.match(await text("price-summary"), /285,322 fewer/);
  await page.locator("#history-title").focus();
  await page.keyboard.press("/");
  await page.fill("#query", "openAgentTurn");
  await page.keyboard.press("Enter");
  assert.match(await text("public-import"), /import \{ openAgentTurn \} from "@admetos\/sdk\/agent"/);
  await page.click('[data-copy="public-import"]');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await text("public-import"));
  await page.selectOption("#module", "@admetos/sdk/geometry");
  await page.fill("#symbol", "CellLayout");
  assert.match(await text("public-import"), /import type \{ CellLayout \}/);
  await page.selectOption("#module", "admetos_agent");
  await page.fill("#symbol", "AgentTurn");
  assert.equal(await text("public-import"), "from admetos_agent import AgentTurn");
  assert.match(await text("public-type"), /async def reconcile/);
  await page.selectOption("#module", "admetos_agent.https");
  await page.fill("#symbol", "gateway");
  assert.equal(await text("public-import"), "from admetos_agent.https import gateway");
  assert.match(await text("public-type"), /https:\/\/mcp\.admetos\.org/);
  await page.locator('#signature a[href="#python"]').click();
  assert.equal(await page.locator(".chapter.current").getAttribute("id"), "python");
  await go("data");
  await page.selectOption("#asset", "interop.json");
  await page.waitForFunction(() => document.querySelector("#contents").textContent.includes('"fixtureVersion"'));
  const download = page.waitForEvent("download");
  await page.click("#download");
  const payload = await download;
  assert.equal(payload.suggestedFilename(), "interop.json");
  assert.equal(await readFile(await payload.path(), "utf8"), await text("contents"));
  await go("verification");
  await page.goBack();
  await page.waitForSelector("#data.current");
  assert.equal(await page.locator("#asset").inputValue(), "interop.json");
  await go("overview");
  if (process.argv[3]) {
    assert(process.argv[3].endsWith(".pdf"));
    await page.emulateMedia({ media: "print", colorScheme: "light" });
    await page.evaluate(() => {
      document.title = "Admetos application SDK · " + document.querySelector("footer span").innerText;
      for (const a of document.querySelectorAll('a[href^="#data~"]')) a.replaceWith(a.innerText);
    });
    const links = page.locator("#cover div a");
    const keys = await links.evaluateAll((anchors) => anchors.map((a) => a.hash.slice(1)));
    const script = fileURLToPath(new URL("./print-index.py", import.meta.url));
    const inspect = (input) => JSON.parse(execFileSync(process.env.GUIDE_PYTHON ?? "python3",
      ["-IB", script, ...keys], { input, encoding: "utf8" }));
    const print = () => page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true, outline: true });
    // A browser or font update can change pagination. Read this rendition's destinations.
    const index = inspect(await print());
    await links.evaluateAll((anchors, pages) => anchors.forEach((a, i) => {
      const number = document.createElement("span");
      number.textContent = String(pages[i]);
      a.append(number);
    }), index.chapters);
    const pdf = await print();
    assert.deepEqual(inspect(pdf), index);
    await writeFile(process.argv[3], pdf);
    console.log(index.pages, "pages with", keys.length, "verified chapter links and page numbers.");
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(accessibility, []);
  console.log("Verified 32 attachment transfers, 28 quota schedules, 49 read results, 72 clock and load comparisons, 29 writer workloads, nine recovery steps, 15 membership placements, 60 directory comparisons, eleven catalog views, 38 service histories, five gate assignments, four reserve plans on two cuts, sixteen first reads, eight browser outcomes, geometry, capacity controls, joint census map, live interval pricing, archived movement budgets, deployment peaks, six temporal histories, search, copying, types, downloads, history and offline isolation.");
} finally {
  await browser.close();
}
