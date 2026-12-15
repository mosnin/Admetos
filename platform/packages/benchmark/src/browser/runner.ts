// source: Heat Ray's product eval (overkill-team, scripts/evals/tasks.mjs and lib.mjs: settling a page, running a
// person's jobs through Playwright), repurposed. Here the runner drives a job card's scripted path and measures, at
// every screen state the path visits: interactions (Effort), INP and time to the next needed control (Speed), the aria
// tree (Calm, Truth), the backstop detectors (Craft), axe (Access), console errors, requests and layout shifts.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fill, type Check, type JobCard, type Persona, type Step, type Target } from "../jobs.ts";
import { DETECT, type DetectFinding } from "./detect.ts";
import type { PW } from "./playwright.ts";

export interface Profile {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
  theme: "light" | "dark";
  /** CPU slowdown and network conditions after the page loads: the spec's throttled mid-tier phone on 4G. */
  throttle: boolean;
}

/** The fixed profile every scored run uses. */
export const PHONE: Profile = { name: "phone", width: 390, height: 844, mobile: true, theme: "light", throttle: true };
/** Craft is checked at both widths in both themes. */
export const VARIANTS: Profile[] = [
  { name: "1440-light", width: 1440, height: 900, mobile: false, theme: "light", throttle: false },
  { name: "1440-dark", width: 1440, height: 900, mobile: false, theme: "dark", throttle: false },
  { name: "375-light", width: 375, height: 812, mobile: true, theme: "light", throttle: false },
  { name: "375-dark", width: 375, height: 812, mobile: true, theme: "dark", throttle: false },
];

/** A mid-tier phone: four times slower than a desktop CPU; 4G at 150 ms round trip, 1.6 Mb/s down, 750 kb/s up. */
export const CPU_SLOWDOWN = 4;
export const NETWORK_4G = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };

/** How long after a press or key a field the page focuses still counts as the page's answer to it (a throttled phone included). */
export const FOCUS_RESPONSE_MS = 1_000;

/**
 * The in-page recorder. Pointer activations, key commands and field focus are counted by the page itself, and each
 * count and event timing is sent to the runner as it happens (`__benchSink`), because a full document navigation
 * replaces the page's own record: the runner's tally is what outlives it.
 */
const RECORDER = (FOCUS_RESPONSE_MS: number) => {
  const w = window as unknown as Record<string, unknown>;
  // Bundlers may wrap functions in __name(); the page has none.
  w.__name = w.__name || ((f: unknown) => f);
  const B = { n: 0, lastInput: -1e9, shifts: [] as { t: number; v: number }[], inter: {} as Record<number, number>, log: [] as string[] };
  w.__bench = B;
  // Interaction ids restart in every document: a document key keeps two documents' interactions apart.
  const doc = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const sink = (...a: unknown[]) => {
    const f = w.__benchSink as ((...x: unknown[]) => unknown) | undefined;
    if (typeof f !== "function") return;
    try {
      void Promise.resolve(f(...a)).catch(() => {});
    } catch {
      // the runner is gone
    }
  };
  addEventListener(
    "pointerdown",
    (e) => {
      if (!e.isTrusted) return;
      B.n++;
      B.lastInput = performance.now();
      B.log.push("pointer");
      sink("count", "pointer");
    },
    true,
  );
  // The second press of a double-click is the same gesture as the first: one interaction, not two. A pointer event
  // carries no click count, so the press it already counted is taken back when its mouse event says it is the second.
  addEventListener(
    "mousedown",
    (e) => {
      if (!e.isTrusted || e.detail < 2) return;
      const i = B.log.lastIndexOf("pointer");
      if (i < 0) return;
      B.n--;
      B.log.splice(i, 1);
      sink("uncount", "pointer");
    },
    true,
  );
  addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted) return;
      const command = (e.key.length > 1 && !["Shift", "Control", "Alt", "Meta", "CapsLock", "Process", "Unidentified"].includes(e.key)) || ((e.ctrlKey || e.metaKey) && e.key.length === 1);
      if (command) {
        B.n++;
        B.log.push(`key:${e.key}`);
        sink("count", `key:${e.key}`);
      }
      B.lastInput = performance.now();
    },
    true,
  );
  addEventListener(
    "focusin",
    (e) => {
      const t = e.target as Element | null;
      // A field the page focuses in answer to the person's last press or key is the page's response, not another act:
      // only a focus that no recent input explains is counted.
      if (t && t.matches && t.matches("input, textarea, select, [contenteditable=true]") && performance.now() - B.lastInput > FOCUS_RESPONSE_MS) {
        B.n++;
        B.log.push("focus");
        sink("count", "focus");
      }
    },
    true,
  );
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!e.hadRecentInput) B.shifts.push({ t: e.startTime, v: e.value });
    }).observe({ type: "layout-shift", buffered: true });
  } catch {
    // no layout-shift entries in this browser
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & { interactionId?: number })[]) {
        const id = e.interactionId ?? 0;
        if (id > 0) {
          B.inter[id] = Math.max(B.inter[id] ?? 0, e.duration);
          sink("inter", `${doc}:${id}`, e.duration);
        }
      }
    }).observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
  } catch {
    // no event timing in this browser
  }
};

export interface StateCapture {
  id: string;
  profile: string;
  aria: string;
  findings: DetectFinding[];
  axe: { id: string; impact: string | null; help: string; nodes: number }[] | null;
  consoleErrors: string[];
  screenshot: string | null;
  /** Layout shift (no recent input) in the half second after the state settled. */
  shift: number;
}

export interface RunResult {
  card: string;
  persona: string;
  profile: string;
  finished: boolean;
  error: string | null;
  interactions: number;
  /** Interactions by kind, for the work order. */
  log: string[];
  /** Worst interaction latency (INP over fewer than fifty interactions is the worst one), ms. null: none measured. */
  inp: number | null;
  /** Per step: ms from the previous action until this step's control was visible, enabled and still. null for keys. */
  ttnc: (number | null)[];
  states: StateCapture[];
  hosts: string[];
  /** Steps whose control was not reachable by the keyboard alone. */
  keyboardMisses: string[];
  /** How many steps of the script were performed before the run ended. */
  steps: number;
}

export interface RunOptions {
  url: string;
  profile: Profile;
  /** Capture every screen state (aria, detectors, screenshots); axe runs where `axe` is set. */
  capture?: boolean;
  axe?: boolean;
  outDir?: string;
  typeScale?: number[];
  /** Extra query parameters (failure injection). */
  query?: Record<string, string>;
  /** A window property set to true once the first screen has loaded (failure injection armed after the reads). */
  arm?: string;
  timeoutMs?: number;
}

let axeSource: string | null = null;
function axe(): string {
  if (axeSource === null) axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  return axeSource;
}

export async function openPage(browser: PW, profile: Profile) {
  const context = await browser.newContext({
    viewport: { width: profile.width, height: profile.height },
    isMobile: profile.mobile,
    hasTouch: profile.mobile,
    colorScheme: profile.theme,
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
  });
  const tally = newTally();
  await context.exposeBinding("__benchSink", (_source: unknown, kind: string, a: unknown, b: unknown) => record(tally, kind, a, b));
  await context.addInitScript(RECORDER, FOCUS_RESPONSE_MS);
  const page = await context.newPage();
  return { context, page, tally };
}

/** The runner's own count of a run, across every document the run visits. Counting starts when `on` is set. */
export interface Tally {
  on: boolean;
  n: number;
  log: string[];
  /** Worst event duration per interaction, keyed by document and interaction id. */
  inter: Map<string, number>;
}

export function newTally(): Tally {
  return { on: false, n: 0, log: [], inter: new Map() };
}

/** One message from a page's recorder: a counted interaction, or an event timing for an interaction. */
export function record(t: Tally, kind: string, a: unknown, b: unknown): void {
  if (!t.on) return;
  if (kind === "count") {
    t.n++;
    t.log.push(String(a));
  } else if (kind === "uncount") {
    const i = t.log.lastIndexOf(String(a));
    if (i < 0) return;
    t.n--;
    t.log.splice(i, 1);
  } else if (kind === "inter" && typeof b === "number" && Number.isFinite(b)) {
    const k = String(a);
    t.inter.set(k, Math.max(t.inter.get(k) ?? 0, b));
  }
}

export function startUrl(base: string, path: string, ...queries: Record<string, string>[]): string {
  const u = new URL(path, base.endsWith("/") ? base : `${base}/`);
  for (const q of queries) for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.toString();
}

function locate(page: PW, t: Target, persona: Persona | null) {
  const name = persona ? fill(t.name, persona) : t.name;
  const re = new RegExp(t.exact === false ? escapeRe(name) : `^${escapeRe(name)}$`, "i");
  return page.getByRole(t.role, { name: re }).nth(t.nth ?? 0);
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const stepTarget = (s: Step): Target | null => ("click" in s ? s.click : "dblclick" in s ? s.dblclick : "fill" in s ? s.fill : "upload" in s ? s.upload : null);

/**
 * What a person types into a field to get `value`, given what it holds and what of it is selected: only the part that
 * replaces the selection, when the rest already reads right (a name's stem selected, its extension kept). Null when
 * the selection does not line up and the field has to be cleared first.
 */
export function typedOver(current: string, start: number | null, end: number | null, value: string): string | null {
  if (start === null || end === null || start > end || end > current.length) return null;
  const before = current.slice(0, start);
  const after = current.slice(end);
  if (value.length < before.length + after.length || !value.startsWith(before) || !value.endsWith(after)) return null;
  return value.slice(before.length, value.length - after.length);
}

/** Waits for the page to settle: load, a quiet network, two frames. */
export async function settle(page: PW, ms = 250) {
  await page.waitForLoadState("load").catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.waitForTimeout(ms).catch(() => {});
}

/** On screen without scrolling: the element's centre is inside the window and nothing covers it. */
async function inView(loc: PW): Promise<boolean> {
  return loc
    .evaluate((el: Element) => {
      const r = el.getBoundingClientRect();
      const x = r.left + Math.min(r.width / 2, 20);
      const y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
      const hit = document.elementFromPoint(x, y);
      return !!hit && (el === hit || el.contains(hit) || hit.contains(el));
    })
    .catch(() => false);
}

/** A tab, radio or switch-like choice that is already selected. */
async function chosen(loc: PW): Promise<boolean> {
  return loc
    .evaluate((el: Element) => {
      const role = el.getAttribute("role") ?? (el instanceof HTMLInputElement && el.type === "radio" ? "radio" : "");
      if (role === "tab") return el.getAttribute("aria-selected") === "true";
      if (role === "radio") return el.getAttribute("aria-checked") === "true" || (el instanceof HTMLInputElement && el.checked);
      return false;
    })
    .catch(() => false);
}

/** Reachable by Tab: focusable in the tab order, or an item of a composite widget whose own stop is in the tab order. */
async function keyboardReachable(loc: PW): Promise<boolean> {
  return loc
    .evaluate((el: HTMLElement) => {
      if ((el as HTMLButtonElement).disabled) return false;
      if (el.tabIndex >= 0) return true;
      const composite = el.closest("[role=tablist], [role=menu], [role=listbox], [role=radiogroup], [role=tree], [role=grid], [role=toolbar]");
      return !!composite && [...composite.querySelectorAll<HTMLElement>("*")].some((n) => n.tabIndex >= 0);
    })
    .catch(() => false);
}

async function captureState(page: PW, id: string, opts: RunOptions, errors: string[]): Promise<StateCapture> {
  await settle(page, 150);
  const before = await page.evaluate(() => performance.now());
  await page.waitForTimeout(500);
  const shift = await page.evaluate((t: number) => ((window as unknown as { __bench: { shifts: { t: number; v: number }[] } }).__bench.shifts.filter((s) => s.t > t).reduce((a, s) => a + s.v, 0)), before);
  const aria = await page.locator("body").ariaSnapshot().catch(() => "");
  const findings: DetectFinding[] = await page.evaluate(DETECT, { typeScale: opts.typeScale ?? [] }).catch((e: unknown) => [{ check: "empty-region", msg: `detectors failed: ${String(e).split("\n")[0]}`, box: null }]);
  let violations: StateCapture["axe"] = null;
  if (opts.axe) {
    await page.addScriptTag({ content: axe() }).catch(() => {});
    violations = await page
      .evaluate(async () => {
        const a = (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string | null; help: string; nodes: unknown[] }[] }> } }).axe;
        const r = await a.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }, resultTypes: ["violations"] });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length }));
      })
      .catch(() => null);
  }
  let screenshot: string | null = null;
  if (opts.outDir) {
    const dir = join(opts.outDir, "shots");
    mkdirSync(dir, { recursive: true });
    screenshot = `shots/${id.replace(/[^a-z0-9#-]+/gi, "_").replace("#", "--")}--${opts.profile.name}.png`;
    await page.screenshot({ path: join(opts.outDir, screenshot) }).catch(() => (screenshot = null));
  }
  return { id, profile: opts.profile.name, aria, findings, axe: violations, consoleErrors: errors.splice(0), screenshot, shift: Math.round(shift * 1000) / 1000 };
}

async function check(page: PW, c: Check, persona: Persona): Promise<boolean> {
  if ("visible" in c) return locate(page, c.visible, persona).waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false);
  // A row may leave with an exit animation or after the write settles: wait for it to go, as for a visible check.
  if ("absent" in c) return locate(page, c.absent, persona).waitFor({ state: "hidden", timeout: 5_000 }).then(() => true, () => false);
  if ("text" in c) return page.getByText(fill(c.text, persona)).first().waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false);
  if ("row" in c) {
    let loc = page.getByRole(c.row.role);
    for (const t of c.row.has) loc = loc.filter({ hasText: fill(t, persona) });
    return loc.first().waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false);
  }
  const loc = locate(page, c.open, persona);
  if (!(await loc.isVisible().catch(() => false))) return false;
  await loc.click({ timeout: 5_000 });
  await settle(page, 200);
  return true;
}

export async function runChecks(page: PW, checks: readonly Check[], persona: Persona): Promise<boolean> {
  for (const c of checks) if (!(await check(page, c, persona))) return false;
  return true;
}

/** Performs one step the way a person would; returns extra interactions the page cannot see (a scroll, a file picked). */
export async function act(page: PW, step: Step, persona: Persona, timeoutMs: number): Promise<number> {
  let extra = 0;
  if ("press" in step) {
    await page.keyboard.press(step.press);
    return 0;
  }
  const t = stepTarget(step)!;
  const loc = locate(page, t, persona);
  await loc.waitFor({ state: "visible", timeout: timeoutMs });
  // A tab or option that is already the chosen one is left alone: a person does not choose what is chosen.
  if ("click" in step && (await chosen(loc))) return 0;
  if (!(await inView(loc))) {
    extra++; // a scroll a person has to make to reach it
    await loc.scrollIntoViewIfNeeded().catch(() => {});
  }
  if ("click" in step) await loc.click({ timeout: timeoutMs });
  else if ("dblclick" in step) await loc.dblclick({ timeout: timeoutMs });
  else if ("fill" in step) {
    // A field that already has the focus is typed into, not clicked first.
    const focused = await loc.evaluate((el: Element) => el === document.activeElement).catch(() => false);
    if (!focused) await loc.click({ timeout: timeoutMs });
    const value = fill(step.value, persona);
    const field = await loc
      .evaluate((el: HTMLInputElement) => ({ current: el.value ?? "", start: el.selectionStart ?? null, end: el.selectionEnd ?? null }))
      .catch(() => ({ current: "", start: null, end: null }));
    // Typing over what the page already selected needs no select-all; anything else is cleared first.
    const over = field.current ? typedOver(field.current, field.start, field.end, value) : value;
    if (over !== null) {
      if (over) await page.keyboard.type(over);
    } else {
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type(value);
    }
  } else if ("upload" in step) {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: timeoutMs }), loc.click({ timeout: timeoutMs })]);
    const name = fill(step.file.name, persona);
    await chooser.setFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.alloc(step.file.bytes, 97) });
    extra++; // the file picked in the system dialog
  }
  return extra;
}

/** Runs one card for one persona on one profile and measures it. */
export async function runCard(browser: PW, card: JobCard, persona: Persona, opts: RunOptions): Promise<RunResult> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const { context, page, tally } = await openPage(browser, opts.profile);
  const errors: string[] = [];
  const hosts = new Set<string>();
  page.on("console", (m: PW) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e: Error) => errors.push(String(e.message ?? e)));
  page.on("request", (r: PW) => {
    try {
      const u = new URL(r.url());
      if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "ws:" || u.protocol === "wss:") hosts.add(u.hostname);
    } catch {
      // data: and blob: URLs have no host
    }
  });
  const result: RunResult = { card: card.id, persona: persona.id, profile: opts.profile.name, finished: false, error: null, interactions: 0, log: [], inp: null, ttnc: [], states: [], hosts: [], keyboardMisses: [], steps: 0 };
  try {
    await page.goto(startUrl(opts.url, card.start, persona.query, opts.query ?? {}), { waitUntil: "load", timeout: 60_000 });
    await settle(page);
    if (opts.profile.throttle) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", NETWORK_4G);
    }
    if (opts.arm) await page.evaluate((k: string) => void ((window as unknown as Record<string, unknown>)[k] = true), opts.arm);
    // Loading is not part of the job; counting starts at the first screen. The tally is the runner's, so a page that
    // navigates mid-job keeps what the documents before it recorded.
    await page.evaluate(() => 0);
    Object.assign(tally, newTally(), { on: true });
    errors.splice(0);
    let extra = 0;
    const extraLog: string[] = [];
    // Time to the next needed control runs from the dispatch of the action before it (the first step: from the first
    // screen) to that control being visible, enabled and still. The settling after an action is inside the window,
    // so a slow response is paid for; only the harness's own capture work is taken out. Measured on the runner's
    // clock, which a navigation does not reset.
    let dispatched: number | null = null;
    for (let i = 0; i < card.script.length; i++) {
      const step = card.script[i]!;
      const c0 = Date.now();
      if (opts.capture) result.states.push(await captureState(page, `${card.id}#${i}`, opts, errors));
      const captureMs = Date.now() - c0;
      const target = stepTarget(step);
      if (target) {
        const t0 = dispatched !== null ? dispatched + captureMs : Date.now();
        const loc = locate(page, target, persona);
        await loc.waitFor({ state: "visible", timeout: timeoutMs });
        for (let k = 0; k < 200 && !(await loc.isEnabled().catch(() => true)); k++) await page.waitForTimeout(16);
        const ta = Date.now();
        const taPage: number = await page.evaluate(() => performance.now());
        await page.waitForTimeout(500);
        const last: number = await page.evaluate((t: number) => Math.max(-1, ...(window as unknown as { __bench: { shifts: { t: number }[] } }).__bench.shifts.filter((s) => s.t > t).map((s) => s.t)), taPage);
        result.ttnc.push(Math.round(ta - t0 + (last > taPage ? last - taPage : 0)));
        if (!(await keyboardReachable(loc))) result.keyboardMisses.push(`${card.id}#${i} ${target.role} "${fill(target.name, persona)}"`);
      } else result.ttnc.push(null);
      dispatched = Date.now();
      const e = await act(page, step, persona, timeoutMs);
      result.steps = i + 1;
      extra += e;
      if (e) extraLog.push(...Array(e).fill("upload" in step ? "pick-file" : "scroll"));
      await settle(page, 100);
    }
    if (opts.capture) result.states.push(await captureState(page, `${card.id}#end`, opts, errors));
    // A round trip to the page lets the recorder's last messages arrive before the tally is read.
    await page.evaluate(() => 0).catch(() => 0);
    const inter = [...tally.inter.values()];
    result.interactions = tally.n + extra;
    result.log = [...tally.log, ...extraLog];
    result.inp = inter.length ? Math.round(Math.max(...inter)) : null;
    result.finished = await runChecks(page, card.assert, persona);
    if (!result.finished) result.error = "the end-state assertion did not hold";
  } catch (e) {
    result.error = String(e instanceof Error ? e.message : e).split("\n")[0]!;
  } finally {
    result.hosts = [...hosts];
    await context.close();
  }
  return result;
}

export interface ActResult {
  act: string;
  ran: boolean;
  gone: boolean;
  restored: boolean;
  /** The confirmation probe: cancelling at the confirmation kept the state. null: the act declares none. */
  asked: boolean | null;
  error: string | null;
}

/** Runs a destructive act, checks the state is gone, then takes the way back and checks it returned. */
export async function runAct(
  browser: PW,
  url: string,
  a: { id: string; query: Record<string, string>; start: string; steps: Step[]; gone: Check[]; undo: Step[]; restored: Check[]; confirm?: { at: number; cancel: Step[]; kept: Check[] } },
): Promise<ActResult> {
  const persona: Persona = { id: a.id, query: a.query, brings: {}, wants: {}, before: {} };
  const out: ActResult = { act: a.id, ran: false, gone: false, restored: false, asked: a.confirm ? false : null, error: null };
  if (a.confirm) {
    // First on a page of its own: walk up to the confirmation, say no, and check nothing was lost.
    const { context, page } = await openPage(browser, VARIANTS[0]!);
    try {
      await page.goto(startUrl(url, a.start, a.query), { waitUntil: "load", timeout: 60_000 });
      await settle(page);
      for (const s of [...a.steps.slice(0, a.confirm.at), ...a.confirm.cancel]) {
        await act(page, s, persona, 10_000);
        await settle(page, 100);
      }
      out.asked = await runChecks(page, a.confirm.kept, persona);
    } catch {
      // No confirmation to cancel: the act did not ask.
    } finally {
      await context.close();
    }
  }
  const { context, page } = await openPage(browser, VARIANTS[0]!);
  try {
    await page.goto(startUrl(url, a.start, a.query), { waitUntil: "load", timeout: 60_000 });
    await settle(page);
    for (const s of a.steps) {
      await act(page, s, persona, 10_000);
      await settle(page, 100);
    }
    out.ran = true;
    out.gone = await runChecks(page, a.gone, persona);
    if (a.undo.length) {
      for (const s of a.undo) {
        await act(page, s, persona, 10_000);
        await settle(page, 100);
      }
      out.restored = await runChecks(page, a.restored, persona);
    }
  } catch (e) {
    out.error = String(e instanceof Error ? e.message : e).split("\n")[0]!;
  } finally {
    await context.close();
  }
  return out;
}

/** Opens every menu on a page and returns the names of the menu items that match the destructive pattern. */
export async function crawlDestructive(browser: PW, url: string, start: string, query: Record<string, string>, pattern: RegExp): Promise<string[]> {
  const { context, page } = await openPage(browser, VARIANTS[0]!);
  const found = new Set<string>();
  try {
    await page.goto(startUrl(url, start, query), { waitUntil: "load", timeout: 60_000 });
    await settle(page);
    const triggers = page.locator("[aria-haspopup=menu], [aria-haspopup=true]");
    const n = Math.min(await triggers.count(), 40);
    for (let i = 0; i < n; i++) {
      const t = triggers.nth(i);
      if (!(await t.isVisible().catch(() => false))) continue;
      await t.click({ timeout: 3_000 }).catch(() => {});
      await page.waitForTimeout(150);
      for (const item of await page.getByRole("menuitem").all()) {
        const name = ((await item.getAttribute("aria-label").catch(() => null)) ?? (await item.innerText().catch(() => ""))).trim();
        if (pattern.test(name)) found.add(name);
      }
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(100);
    }
  } finally {
    await context.close();
  }
  return [...found].sort();
}
