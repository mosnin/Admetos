// Review only a freshly generated local handbook. Use a private working directory.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const label = "https://handbook.invalid/local";
const file = resolve(process.argv[2]);
const verify = process.argv.includes("--verify");
const save = process.argv.includes("--views");
const print = process.argv.includes("--print");
const folder = dirname(file);
const source = readFileSync(file);
const report = { digest:createHash("sha256").update(source).digest("hex"), layouts:[], access:[], pages:[] };
const events = [];
const browser = await chromium.launch({executablePath:process.env.CHROMIUM, headless:true, timeout:240000,
  args:["--disable-background-networking", "--disable-dev-shm-usage"]});
try {
  const context = await browser.newContext({offline:true,serviceWorkers:"block",locale:"en-US",
    viewport:{width:1430,height:992}, colorScheme:"light", reducedMotion:"reduce"});
  const page = await context.newPage();
  page.setDefaultTimeout(240000);
  page.on("console", m => { if (m.type() === "error") events.push(m.text().slice(0,180)); });
  page.on("pageerror", e => events.push(e.message.slice(0,180)));
  page.on("request", req => { if (req.url() !== label && !req.url().startsWith("data:")) events.push("Unexpected request"); });
  page.on("download", () => events.push("Unexpected download"));
  if (verify) await page.addInitScript({path:require.resolve("axe-core/axe.min.js")});
  await page.route(label, r => r.fulfill({contentType:"text/html; charset=utf-8", body:source}));
  await page.goto(label);
  await page.evaluate(() => document.fonts.ready);
  assert.deepEqual(events, []);
  assert.equal(await page.evaluate(() => document.fonts.check("500 1rem Inter")), true);
  const $ = id => page.locator("#" + id);
  const text = id => $(id).textContent();
  const jump = async dest => {
    const root = dest.split("/")[0].split("--")[0];
    const key = root === "layers" ? "architecture" : root === "imports" ? "languages" : root;
    await page.evaluate(d => { location.hash = d; }, dest);
    await page.waitForFunction(id => document.querySelector("article.current")?.id === id, key);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  };
  const layout = async name => {
    const measure = await page.evaluate(() => {
      const w = innerWidth;
      const issues = [];
      for (const element of document.querySelectorAll("article.current *,header *")) {
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height || element.closest(".source-code,.table-wrap,select")) continue;
        if (rect.left < -2 || rect.right > w+2) issues.push([element.localName,element.className,Math.round(rect.right)]);
      }
      return { width:w, actual:document.documentElement.scrollWidth, height:document.body.scrollHeight,
        chapter:document.querySelector("article.current")?.id, overflow:issues.slice(0,6) };
    });
    report.layouts.push({name,...measure});
    if (save && name) await page.screenshot({path:join(folder,name + ".png"),animations:"disabled",timeout:240000});
    if (name) console.log(name,measure.chapter,measure.width,measure.actual,measure.overflow.length);
  };
  const review = async (name, scheme) => {
    const violations = await page.evaluate(async () => (await window.axe.run(document, {
      runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]},
      resultTypes:["violations"]
    })).violations.map(v => ({id:v.id, nodes:v.nodes.slice(0,5).map(x => [x.target,x.failureSummary])})));
    console.log("accessibility",name,scheme,violations.map(v => v.id));
    report.access.push({name,scheme,violations});
  };
  report.pages = await page.locator("article").evaluateAll(arr => arr.map(el => el.id));
  assert.equal(report.pages.length,21);
  assert.equal(await page.locator("article:visible").count(),1);
  const catalog = JSON.parse(await text("catalog"));
  const version = JSON.parse(catalog.files["docs/sdk/v1/api.json"]).packages["@admetos/sdk"].version;
  const line = new Map([["0.10.0", "primary"], ["0.10.0-rc.1", "launch"]]).get(version);
  assert.ok(line);
  assert.deepEqual(catalog.reference, {line, typescript: version});
  report.reference = catalog.reference;
  const reference = line[0].toUpperCase() + line.slice(1) + " SDK " + version;
  assert.equal(await page.locator(".edition span").textContent(), reference);
  assert.ok((await page.locator("#welcome .kicker").textContent()).startsWith(reference));
  assert.ok((await page.title()).includes(reference));
  await layout("welcome");
  if (print) {
    await page.emulateMedia({media:"print"});
    assert.equal(await page.locator("article:visible").count(),21);
    const path = join(folder, "guide.pdf");
    const generate = () => page.pdf({
      preferCSSPageSize:true, printBackground:true, tagged:true, outline:true, timeout:360000,
    });
    const checker = process.env.GUIDE_PRINT_INDEX ||
      fileURLToPath(new URL("../sdk-reader/print-index.py",import.meta.url));
    const ids = report.pages.slice(1);
    const index = input => JSON.parse(execFileSync(process.env.GUIDE_PYTHON || "python3",
      ["-IB", checker, ...ids], {input,timeout:180000}));
    const positions = index(await generate());
    await page.evaluate(({ids, numbers}) => {
      for (const [i, id] of ids.entries()) {
        const anchor = document.querySelector(`#contents a[href="#${id}"]`);
        const element = document.createElement("span");
        element.textContent = String(numbers[i]);
        anchor.appendChild(element);
      }
    }, {ids,numbers:positions.chapters});
    const pdf = await generate();
    assert.deepEqual(index(pdf),positions);
    report.print = {...positions, bytes:pdf.length};
    writeFileSync(path,pdf,{flag:"wx"});
    console.log("printed",positions.pages,pdf.length);
    await page.emulateMedia({media:"screen"});
  }
  for (const [i, status] of ["Running · v14","Read refused","Running · v14","Read refused","Read refused"].entries()) {
    await $("scenario").selectOption(String(i));
    assert.equal(await text("answer"),status);
  }
  await $("scenario").selectOption("0");
  await page.keyboard.press("Control+Home");
  await page.locator('#chapters .nav-group a[href="#first-read"]').click();
  await $("first-read").waitFor({state:"visible"});
  await layout("tutorial");
  await jump("architecture");
  await layout("architecture");
  await jump("layers/application");
  assert.equal(await $("layer-pick").inputValue(), "application");
  await layout("layers");
  await $("layer-summary").locator('a[href="#layers/owner"]').click();
  await page.waitForFunction(() => document.getElementById("layer-pick").value === "owner");
  assert.equal(await $("layer-summary").locator('a[href="#layers/authority"]').count(), 1);
  await $("layer-pick").selectOption("ledger");
  assert.equal(await $("layer-summary").locator('a[href="#layers/admission"]').count(), 1);
  await jump("layers/toString");
  assert.equal(await $("layer-pick").inputValue(), "application");

  await jump("imports/@admetos/sdk/auth");
  assert.equal(await $("import-pick").inputValue(), "@admetos/sdk/auth");
  await layout("imports");
  await $("import-summary").locator('a[href="#layers/authority"]').click();
  await page.waitForFunction(() => document.getElementById("layer-pick").value === "authority");
  await $("search").click();
  await $("query").fill("admetos_agent.https");
  await $("query").press("Enter");
  await page.waitForFunction(() => document.getElementById("import-pick").value === "admetos_agent.https");
  assert.equal(await $("import-summary").locator("b").textContent(), "Existing");
  for (const [kind, count] of [["Peer",8],["Native",19],["Existing",21],["Host",11],["",59]]) {
    await $("import-status").selectOption(kind);
    assert.equal(await $("import-pick").locator("option").count(), count);
  }
  await $("import-filter").fill("admetos_agent");
  assert.equal(await $("import-pick").locator("option").count(), 2);
  await $("import-filter").fill("zzzz-not-an-import");
  assert.ok(await $("import-pick").isDisabled());
  await jump("imports/__proto__");
  assert.equal(await $("import-pick").inputValue(), "@admetos/sdk/auth");
  if (verify) {
    report.maps = await page.evaluate(() => {
      const $ = id => document.getElementById(id);
      const choose = (type, name) => {
        const field = $(type + "-pick");
        field.value = name;
        field.dispatchEvent(new Event("change"));
        const el = $(type + "-summary");
        const links = Array.from(el.querySelectorAll("a"), a => a.getAttribute("href"));
        for (const href of links) {
          if (!href.startsWith("#")) throw Error("Unexpected map link");
          const dest = href.slice(1);
          if (dest.startsWith("layers/") || dest.startsWith("imports/")) continue;
          if (dest.startsWith("files/") ? !Object.hasOwn(data.files,dest.slice(6)) : !$(dest)) {
            throw Error("Unresolved map destination " + dest);
          }
        }
        return { el, links };
      };
      const data = JSON.parse($("catalog").textContent);
      const plan = JSON.parse(data.files["rust/inventory/layers-1.27.json"]);
      const parts = [...plan.groups, ...plan.isolated];
      for (const part of parts) {
        const {el,links} = choose("layer",part.id);
        const all = new Set(part.requires);
        for (const name of all) {
          for (const dep of parts.find(p => p.id === name).requires) all.add(dep);
        }
        for (const name of all) if (!links.includes("#layers/" + name)) throw Error("Missing prerequisite");
        const direct = Array.from(el.querySelectorAll(".map-sides > :first-child a"),a => a.textContent);
        const reverse = Array.from(el.querySelectorAll(".map-sides > :last-child a"),a => a.textContent);
        if (direct.join() !== part.requires.join() ||
            reverse.join() !== parts.filter(p => p.requires.includes(part.id)).map(p => p.id).join() ||
            !links.includes("#files/rust/" + part.exercise) || !el.textContent.includes(part.role)) {
          throw Error("Wrong dependency map for " + part.id);
        }
      }
      const paths = Array.from(document.querySelectorAll("tr[data-import]"));
      for (const tr of paths) {
        const name = tr.dataset.import;
        const {el,links} = choose("import",name);
        if (tr.cells[1].textContent === "Native") {
          const geometry = tr.cells[2].querySelector("a").hash.startsWith("#files/rust/geometry/");
          const deps = links.filter(url => url.startsWith("#layers/"));
          if (geometry ? (!links.includes("#files/rust/geometry/tests/placement.rs") || deps.length) :
              (deps.length !== 1 || !parts.some(p => deps.includes("#layers/" + p.id)))) {
            throw Error("Missing native boundary for " + name);
          }
        }
        if (!links.includes("#imports/" + name) || !el.textContent.includes(tr.cells[3].textContent) ||
            el.querySelector("b").textContent !== tr.cells[1].textContent ||
            !el.textContent.includes(tr.cells[2].textContent)) throw Error("Wrong import result for " + name);
      }
      return { boundaries:parts.length, imports:paths.length };
    });
    assert.deepEqual(report.maps, {boundaries:13, imports:59});
  }
  await jump("reads");
  await layout("reads");
  assert.equal(await text("case-title"), "Running · version 14");
  await $("case-actor").selectOption("agent");
  await $("case-load").selectOption("same");
  await $("case-limit").selectOption("1");
  assert.equal(await text("case-title"), "Record at capacity");
  await $("case-condition").selectOption("late");
  assert.equal(await text("rust-reply"), "Err(ReadError::Uncertain)");
  assert.equal(await text("mcp-reply"), "503 · empty body");
  await layout("held-deadline");
  await $("case-other").click();
  await page.waitForFunction(() => document.querySelector("#case-transport").value === "mcp");
  await $("case-source").click();
  await $("source").locator("mark").waitFor();
  assert.equal(JSON.parse(await $("source").locator("mark").textContent()).transport, "mcp");
  await jump("reads/35");
  assert.equal(await text("case-title"), "Read refused");
  assert.match(await text("case-track"), /Discarded/);
  await $("case-reset").click();
  assert.equal(await text("case-title"), "Running · version 14");
  await jump("reads/999");
  assert.equal(await text("case-source"), "Observation 1 of 336");
  if (verify) {
    report.cases = await page.evaluate(() => {
      const $ = id => document.getElementById(id);
      const items = JSON.parse($("catalog").textContent).files["rust/inventory/reads-1.27.jsonl"]
        .trimEnd().split("\n").map(line => JSON.parse(line));
      const answers = {returned:["Ok(Some(status))", "structuredContent"], absent:["Ok(None)", "not_found"],
        refused:["ReadError::Refused", "forbidden"], uncertain:["ReadError::Uncertain", "503"],
        capacity:["ReadError::Capacity", "capacity_exhausted"]};
      let n = 0;
      for (const row of items) {
        for (const key of ["actor","transport","load","limit","condition","present"]) {
          $("case-" + key).value = String(row[key]);
        }
        $("case-condition").dispatchEvent(new Event("change"));
        const stage = [...$("case-track").querySelectorAll("span")].map(s => s.textContent);
        const paired = items[Number($("case-other").hash.split("/")[1])-1];
        const [native, mcp] = answers[row.decision];
        if (!$("rust-reply").textContent.includes(native) || !$("mcp-reply").textContent.includes(mcp) ||
          !$("via-" + row.transport).classList.contains("chosen") ||
          !$("case-source").hash.endsWith("@" + (n+1)) || (stage[0] === "Opened") !== Boolean(row.opened) ||
          (stage[1] !== "Skipped") !== Boolean(row.loaded) || (stage[2] === "Finished") !== Boolean(row.finished) ||
          (stage[2] === "Discarded") !== Boolean(row.discarded) || paired.transport === row.transport ||
          Object.keys(row).some(k => k !== "transport" && paired[k] !== row[k])) throw Error("Read case " + (n+1));
        n++;
      }
      return n;
    });
    assert.equal(report.cases,336);
  }
  await jump("placement");
  await layout("placement");
  await $("collision").click();
  assert.match(await text("key-detail"), /6899/);
  assert.equal(await text("home"), "v1/2960cf");
  assert.equal(await text("cells"), "16,777,216");
  await $("population-depth").selectOption("24");
  assert.equal(await text("skew"), "60.507×");
  await jump("api");
  assert.equal(await $("api-pick").locator("option").count(),165);
  await layout("api");
  for (const [status,count] of [["new",4],["extended",5],["same",156],["",165]]) {
    await $("api-change").selectOption(status);
    assert.equal(await $("api-pick").locator("option").count(),count);
    if (status === "extended") {
      await $("api-pick").selectOption("admetos_sdk::admission::Hold");
      await page.locator("#description summary").click();
      assert.match(await text("description"), /Previous declaration/);
      await layout("extended");
    }
  }
  await $("item-filter").fill("status::Store");
  assert.equal(await $("api-pick").inputValue(),"admetos_sdk::status::Store");
  await page.locator('#description a[href^="#files/"]').click();
  await $("source").locator("mark").waitFor();
  assert.match(await $("source").locator("mark").textContent(),/pub trait Store/);
  await layout("declaration");
  await $("search").click();
  await $("query").fill("admission::Gate");
  await $("query").press("Enter");
  await $("api").waitFor({state:"visible"});
  assert.equal(await $("api-pick").inputValue(),"admetos_sdk::admission::Gate");
  await page.setViewportSize({width:390,height:844});
  await jump("welcome");
  await layout("mobile");
  await jump("reads/273");
  await layout("mobile-case");
  await jump("architecture");
  await layout("mobile-architecture");
  await jump("layers/protocol");
  await layout("mobile-layers");
  await jump("imports/@admetos/contracts/writer-transfer");
  await layout("mobile-imports");
  await jump("welcome");
  await $("open-menu").click();
  await page.locator('#chapters .nav-group a[href="#placement"]').click();
  await $("placement").waitFor({state:"visible"});
  await layout("mobile-keys");
  await page.emulateMedia({colorScheme:"dark"});
  await jump("welcome");
  await layout("dark");
  if (verify) {
    for (const scheme of ["dark","light"]) {
      await page.emulateMedia({colorScheme:scheme});
      await page.setViewportSize({width:scheme === "light" ? 1340 : 390, height:940});
      for (const name of report.pages) {
        await jump(name);
        await layout("");
        await review(name,scheme);
      }
      await $("search").click();
      await review("dialog",scheme);
      await $("end-search").click();
    }
    for (const width of [320,768,960,1280]) {
      await page.setViewportSize({width,height:890});
      for (const name of report.pages) {
        await jump(name);
        await layout("");
      }
    }
    await jump("reads");
    await page.setViewportSize({width:320,height:844});
    const overflow = page.locator("#reads .table-wrap[tabindex='0']").last();
    await overflow.waitFor();
    assert.match(await overflow.getAttribute("aria-label"), /Scroll table/);
    await overflow.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => [...document.querySelectorAll("#reads .table-wrap")].some(t => t.scrollLeft > 0));
    await page.setViewportSize({width:1280,height:890});
    await page.waitForFunction(() => [...document.querySelectorAll("#reads .table-wrap")].every(t =>
      t.hasAttribute("tabindex") === (t.scrollWidth > t.clientWidth)));
    report.keyboardTable = true;
    await jump("api");
    report.checked = await page.evaluate(() => {
      const input = document.getElementById("api-pick");
      let n=0;
      for (const opt of input.options) {
        input.value = opt.value;
        input.dispatchEvent(new Event("change"));
        const node = document.querySelector("#description");
        if (!node.textContent.includes(input.value) || !node.querySelector("pre") ||
            !node.querySelector('a[href^="#files/"]')) throw Error("Missing declaration");
        n++;
      }
      return n;
    });
    assert.equal(report.checked,165);
    await $("item-filter").fill("unavailable");
    assert.equal(await $("api-pick").locator("option").count(),9);
    assert.ok(await $("api-pick").locator('option[value="admetos_sdk::owners::Unavailable"]').count());
    await $("item-filter").fill("zzzzmissing");
    assert.equal(await $("api-pick").isDisabled(),true);
    await $("item-filter").fill("");
    await $("crate").selectOption({label:"admetos_geometry"});
    assert.equal(await $("api-pick").locator("option").count(),17);
    await jump("files");
    report.files = await page.evaluate(() => {
      const data = JSON.parse(document.querySelector("#catalog").textContent);
      const select = document.querySelector("#file-pick");
      const paths = Array.from(select.options, o => o.value);
      for (const path of paths) {
        select.value = path;
        select.dispatchEvent(new Event("change"));
        if (document.querySelector("#source pre").textContent !== data.files[path] ||
            !document.querySelector("#source .digest").textContent.includes(data.hashes[path])) {
          throw Error("Inconsistent source display");
        }
      }
      return paths.length;
    });
    assert.equal(report.files,202);
    await $("file-filter").fill("Cargo.lock");
    assert.equal(await $("file-pick").locator("option").count(),2);
    await $("file-filter").fill("unknown.unknown");
    assert.equal(await $("file-pick").isDisabled(),true);
    await $("file-filter").fill("");
    await page.locator("article.current").focus();
    await page.keyboard.press("/");
    await $("query").fill("zzzzmissing");
    assert.equal(await $("hits").locator("a").count(),0);
    await page.keyboard.press("Escape");
    await $("finder").waitFor({state:"hidden"});
    assert.equal(await $("finder").isVisible(),false);
    assert.equal(await page.evaluate(() => document.activeElement.id),"files");
    // A reader with scripts disabled still gets every chapter, both
    // checked tables and focusable horizontal regions on a small screen.
    const plain = await browser.newContext({offline:true, javaScriptEnabled:false,
      serviceWorkers:"block", viewport:{width:320,height:844}});
    const copy = await plain.newPage();
    await copy.route(label, route => route.fulfill({contentType:"text/html; charset=utf-8", body:source}));
    await copy.goto(label);
    assert.equal(await copy.locator("article:visible").count(), 21);
    assert.equal(await copy.locator("tr[data-layer]:visible").count(), 13);
    assert.equal(await copy.locator("tr[data-import]:visible").count(), 59);
    assert.equal(await copy.locator("select:visible,button:visible,input:visible").count(), 0);
    assert.ok(await copy.locator("#contents").isVisible());
    assert.equal(await copy.locator(".table-wrap:not([tabindex='0'])").count(), 0);
    report.staticChapters = 21;
    await plain.close();
    await jump("files/toString");
    assert.equal(await $("file-pick").inputValue(),"rust/README.md");
  }
  assert.deepEqual(events, []);
  assert.deepEqual(report.layouts.filter(e => e.actual > e.width || e.overflow.length), []);
  assert.deepEqual(report.access.filter(e => e.violations.length), []);
  console.log("Offline reader passed",report.layouts.length,report.access.length,report.digest);
} finally {
  writeFileSync(join(folder,verify ? "verification.json" : "smoke.json"),JSON.stringify({...report,events},null,2)+"\n");
  await browser.close();
}
