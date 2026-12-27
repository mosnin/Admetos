import { collectHealth, checkBudget } from "../health/aggregate.mjs";
import { download, encode, readJson } from "./files.mjs";

const cap = 32 * 1024 * 1024;
const pretty = value => value.toLocaleString("en-US");
const fraction = (value, total) => total ? pretty(value) + " of " + pretty(total) : "No samples";
const label = name => name === "all" ? "All requests" : name;
const targetNames = {
  maxP95Ms: "p95 time", maxP99Ms: "p99 time", maxServerFailurePpm: "server failures",
  maxToolErrorPpm: "tool errors", maxRpcErrorPpm: "RPC errors", maxRateLimitedPpm: "requests limited",
  maxPartialPagePpm: "partial pages",
};

function describe(check) {
  if (check.event) return check.event + " · " + pretty(check.measured) + " observed, " + pretty(check.ceiling) + " allowed";
  const prefix = label(check.operation) + " · ";
  if (check.required) return prefix + pretty(check.measured) + " requests, " + pretty(check.required) + " required";
  if (check.numerator !== undefined) return prefix + targetNames[check.target] + " · " +
    fraction(check.numerator, check.denominator) + ", up to " + pretty(check.ceiling) + " per million allowed";
  return prefix + targetNames[check.target] + " · " +
    (check.measured === null ? "Unavailable" : pretty(check.measured) + " ms") + ", up to " + pretty(check.ceiling) + " ms allowed";
}

// Bound each slice of main-thread work. Drop the original File reference
// when done and never display its name or any part of an invalid record.
async function* read(file, signal) {
  if (!file.size || file.size > cap) throw Error();
  const step = 256 * 1024;
  for (let start = 0; start < file.size; start += step) {
    signal.throwIfAborted();
    const bytes = await file.slice(start, start + step).arrayBuffer();
    if (bytes.byteLength !== Math.min(file.size - start, step)) throw Error();
    yield new Uint8Array(bytes);
    if (start + step < file.size) await new Promise(resolve => setTimeout(resolve, 0));
  }
}

export function startHealth({ byId, element, fill }) {
  const get = key => byId("health-" + key);
  const group = get("group");
  let report, checking;
  const item = (parent, name, value) => {
    const pair = element("div");
    pair.append(element("dt", name), element("dd", value));
    parent.append(pair);
  };
  const status = (key, text, warning = false) => {
    fill("health-" + key, text);
    get(key).classList.toggle("warning", warning);
  };

  function clear() {
    checking?.abort();
    checking = report = undefined;
    get("result").hidden = get("clear").hidden = true;
    get("open").disabled = get("targets").disabled = get("save").disabled = false;
    for (const k of ["group", "metrics", "checks", "counts"]) get(k).replaceChildren();
    status("status", "");
    status("outcome", "");
  }

  function render() {
    const row = report?.operations.find(r => r.operation === group.value);
    const list = get("metrics");
    list.replaceChildren();
    if (!row) return;
    const ms = t => (t === null ? "> " + pretty(report.maxMillis) : pretty(t)) + " ms";
    const add = (title, value) => item(list, title, value);
    add("Requests", pretty(row.requests));
    add("Median time", ms(row.ms.p50));
    add("p95 time", ms(row.ms.p95));
    add("p99 time", ms(row.ms.p99));
    add("Server failures", pretty(row.serverFailures));
    add("Client errors", pretty(row.clientErrors));
    add("HTTP 429 responses", pretty(row.rateLimited));
    add("Tool errors", pretty(row.toolErrors));
    add("RPC errors", pretty(row.rpcErrors));
    if (row.directoryPages) add("Partial pages", fraction(row.partialPages, row.directoryPages));
    if (row.metadata.attempts) add("Metadata reused", fraction(row.metadata.reused, row.metadata.attempts));
    if (row.policy.require_approval) add("Approvals required", pretty(row.policy.require_approval));
    if (row.policy.deny) add("Policy denials", pretty(row.policy.deny));
  }

  async function open(file) {
    clear();
    checking = new AbortController();
    const { signal } = checking;
    get("clear").hidden = false;
    get("open").disabled = true;
    status("status", "Reading local records…");
    try {
      const data = await collectHealth(read(file, signal));
      if (signal.aborted) return;
      const q = data.quality;
      if (!data.clean) {
        status("status", "A complete sample is required. Found " + pretty(q.requestRecords) + " requests, " +
          pretty(q.invalid) + " invalid records and " + pretty(q.unrelated) + " unrelated records.", true);
        return;
      }
      report = data;
      for (const row of report.operations) group.add(new Option(label(row.operation), row.operation));
      render();
      const events = Object.entries(data.events).sort();
      for (const [key, count] of events) item(get("counts"), key, pretty(count));
      get("events").hidden = !events.length;
      get("result").hidden = false;
      status("status", pretty(q.requestRecords) + (q.requestRecords === 1 ? " request and " : " requests and ") +
        pretty(q.eventRecords) + (q.eventRecords === 1 ? " event" : " events") + " in the export.");
      status("outcome", "Open a JSON file with the targets for this release.");
    } catch {
      if (!signal.aborted) status("status", "Cannot read this log. Use NDJSON within the size and record limits.", true);
    } finally {
      if (!signal.aborted) get("open").disabled = false;
    }
  }

  async function compare(file) {
    if (!report) return;
    const { signal } = checking;
    get("targets").disabled = get("save").disabled = true;
    get("checks").replaceChildren();
    delete report.evaluation;
    status("outcome", "Checking targets…");
    try {
      const budget = await readJson(file, 64 * 1024);
      if (signal.aborted) return;
      const evaluation = checkBudget(report, budget);
      report.evaluation = evaluation;
      const misses = evaluation.checks.filter(c => !c.ok);
      status("outcome", misses.length ? pretty(misses.length) + " of " + pretty(evaluation.checks.length) +
        " checks need attention." : "This sample met all " + pretty(evaluation.checks.length) + " targets.", !evaluation.ok);
      for (const check of misses) get("checks").append(element("li", describe(check)));
    } catch {
      if (!signal.aborted) status("outcome", "Targets were not applied. Check the JSON format and 64 KiB limit.", true);
    } finally {
      if (!signal.aborted) get("targets").disabled = get("save").disabled = false;
    }
  }
  for (const [button, picker, run] of [["open", "input", open], ["targets", "budget", compare]]) {
    get(button).addEventListener("click", () => get(picker).click());
    get(picker).addEventListener("change", () => {
      const file = get(picker).files[0];
      get(picker).value = "";
      if (file) void run(file);
    });
  }
  group.addEventListener("change", render);
  get("save").addEventListener("click", () => {
    if (report) download("admetos.mcp.health.json", encode(report));
  });
  get("clear").addEventListener("click", () => {
    clear();
    get("open").focus();
  });
}
