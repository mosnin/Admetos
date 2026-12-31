import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { distinctJson, localBytes } from "./mcp-files.js";
import { compareMcpSources, MCP_SOURCE_BYTES } from "./mcp-sources.js";
import { compose } from "./mcp-services-cli.js";
import { ownerPackage } from "./mcp-owner-cli.js";
import { createMcpEvidencePlan, verifyMcpEvidence } from "./mcp-evidence.js";
import { parseJson } from "@admetos/sdk/mcp-wire";
import { canonicalJson, McpAgentRequirement, McpAgentRule, McpReadTicket } from "@admetos/contracts";
import { verifyMcpMandateHistory, type McpMandateHistory } from "./mcp-mandate-history.js";
import { verifyMcpOAuthTicketReceipt, compareMcpReceipts, verifyMcpAgentReceipts, verifyMcpReceipt, MCP_RECEIPT_BYTES, type McpReceiptExpectation } from "./mcp-receipts.js";
import { MCP_GUIDE_BYTES, prepareMcpGuide, verifyMcpGuide } from "./mcp-guide.js";
import { scaffoldMcpStore } from "./mcp-store.js";
import { scaffoldMcp } from "./scaffold.js";
import { planMcpAdoption, prepareMcpAdoption, prepareMcpPilot } from "./mcp-adoption.js";
import { verifyMcpProposal } from "./mcp-proposal.js";
import { stageMcpProduct } from "./mcp-stage.js";
import { MCP_REGISTRY_BYTES, recordMcpRelease, upgradeMcpProduct } from "./mcp-release.js";
import { reviewMcpProduct } from "./mcp-review.js";
import { MANIFEST_WELL_KNOWN_PATH, MCP_FIXED_INPUT_BYTES, MCP_READ_GRANT_MAX, MCP_READ_LIST_BYTES } from "@admetos/contracts";
import { checkManifest, fetchManifest, type ManifestResult } from "@admetos/sdk";

export const USAGE = `usage: admetos-conformance [<manifest>]
       admetos-conformance --init-mcp-local <id> --origin <https-origin> --out <new-directory>
       admetos-conformance --init-mcp-postgres <id> --origin <https-origin> --issuer <https-origin> --out <new-directory>
       admetos-conformance --init-mcp-worker <id> --origin <https-origin> --issuer <https-origin> --out <new-directory>
       admetos-conformance --init-mcp <id> --origin <https-origin> --out <new-directory>
       admetos-conformance --guide-mcp <file> --listing <file> --instructions <workflow.md> --out <new-file>
       admetos-conformance --init-mcp-store <d1|postgres|convex> --out <new-directory>
       admetos-conformance --mcp <file> [--listing <file>] [--previous <file>] [--previous-listing <file>]
       admetos-conformance --stage-mcp <file> --listing <file> --registry <file> --transport <service|public|disabled> --out <new-file>
       admetos-conformance --package-mcp-worker <request> --expect <request-id> --materials <directory>
           [--controls <directory> (--out <new-directory> | --check <directory> --artifact <artifact-id>)]
       admetos-conformance --compose-mcp <pins> --registry <file> --reviews <directory> --out <new-file>
       admetos-conformance --record-mcp <file> --listing <file> --registry <file>
       admetos-conformance --upgrade-mcp <file> --listing <file> --registry <file> --previous <file> --previous-listing <file> --from <release-id> --out <new-file>
       admetos-conformance --plan-mcp-evidence <subject> --policy <reviewers>
       admetos-conformance --check-mcp-evidence <plan> --expect <plan-id> --journal <file> --head <checkpoint-id> [--anchor <earlier-id>]
       admetos-conformance --check-mcp-mandate-history <file> --expect <capture-digest>
       admetos-conformance --check-mcp-receipt <file> --expect <audit-digest> [--read-list <file> --target <key|client|agent> [--grants <integer|none> [--inputs <file> [--once-per-tool [--issue-together]]|--allow-grouped]]]
       admetos-conformance --check-mcp-receipt <file> --expect <audit-digest> --read-list <file> --target task --inputs <file> [--issue-together]
       admetos-conformance --check-mcp-receipt <file> --expect <audit-digest> --read-list <file> --target agent --agent-rule <inherit|selected|fixed|once>
       admetos-conformance --check-mcp-agent <agent-receipt> --expect <audit-digest> --workspace <workspace-receipt> --expect-workspace <audit-digest> --rule <general|selected|fixed|once|off> [--read-list <file>]
       admetos-conformance --compare-mcp-receipts <earlier> --from <audit-digest> --later <file> --to <audit-digest> [--no-expansion]
       admetos-conformance --compare-mcp-sources <file> --from <source-id> --later <file> --to <source-id> [--out <new-file>] [--check]
       admetos-conformance --plan-mcp <file>
       admetos-conformance --prepare-mcp <file> --plan <file> --listing <file> --out <new-file>
       admetos-conformance --pilot-mcp <file> --plan <file> --only <name[,name...]> [--read-ticket <single-use|fixed-single-use>] --listing <file> --out <new-file>

--plan-mcp-evidence binds a target build to an explicit reviewer policy.
--check-mcp-evidence requires an independently trusted plan and current
journal head. A zero exit means the supplied evidence is current at this
instant. Deployment and operator approval are separate decisions.

--check-mcp-mandate-history checks one isolated spending history against
its independent SHA-256 fingerprint. A missing reply blocks a pass.

--check-mcp-receipt verifies a receipt against the independent fingerprint.
With --read-list it checks the kind, graph off, exact names and scope union
per app. Only key lists require --grants. Use none to require no ceiling.
Specify both the grant count and --inputs before --once-per-tool.
Append --issue-together for a key with one ticket per tool or an OAuth
task whose complete pair or triple must be issued in one request.
Key lists require an exact read commitment unless --allow-grouped permits
an older or editable key. Use --inputs with the original private JSON
when verifying a key restricted to exact arguments. For an agent list,
--agent-rule also checks the individual requirement.
Use --target task for one-time OAuth reads. Supply the original person
list and --inputs. A task always checks exact assignments and arguments.

--check-mcp-agent checks two saved levels in the same workspace against
the exact combined credential rule. An optional list must match the agent's
grouped selection and fit the workspace's saved products and bindings.
Both fingerprints must come from an independent audit source.

--compare-mcp-receipts checks two private files against independent sha256:
values from Audit log · MCP settings. It compares one saved rule offline
and prints counts and possible changes. --no-expansion returns 1 for
any possible expansion, a weaker safety limit, broader choices beneath
the limit or a skipped revision. Neither mode tests live access.

--guide-mcp generates a bounded product SKILL.md from a human workflow
and a complete local release. It prints a review record, never the guide.
Replace --out <new-file> with --check <file> --expect <review-id> to
reproduce the exact bytes and compare an independent review id.

--init-mcp-local writes a read-only adapter with disposable SQLite tests.
--init-mcp-postgres writes a person-only, ticketed PostgreSQL starter for Node and Python.
--init-mcp-worker writes a private, ticketed person read with D1 and local tests.
--init-mcp-store writes command and single-use read stores for an existing product.
Review the schema and permissions. No deployment or connection is made.

--compare-mcp-sources checks two manifest revisions against worksheet pins.
Print counts and flags. --out saves a private change list. --check requires
identical source ids. No prior permission is copied into a new plan.

--plan-mcp prints a source-bound JSON worksheet. Review each null access
entry. --prepare-mcp checks those choices and a complete candidate listing,
then writes a separate proposed manifest. For an unversioned product without
access declarations, --pilot-mcp checks a named subset of reviewed reads and
a listing of exactly those tools. These commands are offline.

--stage-mcp proposes a single new product in a separate local deployment
registry. Choose the transport explicitly. Existing names and destinations
cannot be replaced. Review the digest, binding and destination before use.
--record-mcp reproduces a product release id from retained artifacts.
--upgrade-mcp proposes one in-place change against a separately recorded
release id. Retain the same route and provider exceptions. Review the
complete diff before deploying. All three commands work offline.

--package-mcp-worker measures five local build files against one pinned
request. With four matching controls it exports or checks the controller's
five-file service snapshot. No execution, signatures or approval.

--compose-mcp combines independently pinned service additions against
one base. Each app directory must contain admetos.app.json and tools-list.json.
Only fixed single-use person reads qualify. Review the combined proposal.

For --stage-mcp, --compose-mcp or --upgrade-mcp replace --out <new-file> with
--check <candidate> --expect <proposal-id> to reproduce the reviewed
change from the current registry and the product evidence without writing.
Take the proposal id from a separate controlled record.
For --compose-mcp only, append --guide-targets <new-file> to a check to
export the verified guide targets and report their independent file digest.

--mcp reads only local JSON files. It checks the enterprise manifest,
optionally compares the combined product listing and a previous manifest,
and writes a JSON review report. No deployment or approval is performed.

<manifest> is a file (default: admetos.app.json), an app origin such as
https://app.example (fetches ${MANIFEST_WELL_KNOWN_PATH}), or the full URL of a
manifest. Exits 0 when the manifest is valid, 1 when it is not, 2 when it
could not be read.`;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: typeof fetch;
}

/** Where a manifest comes from: a file, an app origin, or a manifest URL. */
export async function loadManifest(target: string, doFetch: typeof fetch = fetch): Promise<ManifestResult> {
  if (!/^https?:\/\//i.test(target)) return checkManifest(JSON.parse(await readFile(target, "utf8")));
  const url = new URL(target);
  if (url.pathname === "/" && !url.search) return fetchManifest(url.origin, doFetch);
  const res = await doFetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!res.ok) return { ok: false, problems: [`GET ${url.href} returned ${res.status}`] };
  return checkManifest(await res.json());
}

async function localJson(file: string, limit = 4 * 1024 * 1024) {
  return distinctJson(await localBytes(file, limit));
}

async function evidenceFile(file: string, limit: number) {
  const data = await localBytes(file, limit, true);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  // All admitted strings are ASCII identifiers, signatures or digests,
  // without whitespace or escapes. Reject duplicate object keys and aliases.
  let separators = 0;
  for (let i = 0; i < text.length; i++) {
    if ((text[i] === "," || text[i] === "[" || text[i] === "{") && ++separators > 100_000) throw Error();
  }
  const parsed = parseJson(text);
  if (JSON.stringify(parsed) !== text.replace(/[ \t\r\n]/g, "")) throw Error();
  return parsed;
}

async function evidence(args: string[], io: CliIo) {
  const make = args[0] === "--plan-mcp-evidence";
  const options = make ? ["--plan-mcp-evidence", "--policy"] :
    ["--check-mcp-evidence", "--expect", "--journal", "--head", ...(args.length === 10 ? ["--anchor"] : [])];
  if (args.length !== options.length * 2 || options.some((option, i) =>
    args[2 * i] !== option || !args[2 * i + 1] || args[2 * i + 1]!.startsWith("-"))) {
    io.err(USAGE);
    return 2;
  }
  try {
    const first = await evidenceFile(args[1]!, 2 * 1024 * 1024);
    if (make) {
      const plan = await createMcpEvidencePlan(first, await evidenceFile(args[3]!, 2 * 1024 * 1024));
      io.out(JSON.stringify(plan, null, 2));
      return 0;
    }
    const journal = await evidenceFile(args[5]!, 24 * 1024 * 1024);
    const result = await verifyMcpEvidence(first, { planId: args[3]!, journal, head: args[7]!, anchor: args[9] });
    io.out(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } catch {
    io.err("Invalid local evidence inputs. Check private regular files, sizes and formats.");
    return 2;
  }
}

async function mandateHistory(args: string[], io: CliIo) {
  if (args.length !== 4 || !args[1] || args[1].startsWith("-") || args[2] !== "--expect" ||
      !/^sha256:[0-9a-f]{64}$/.test(args[3]!)) {
    io.err(USAGE);
    return 2;
  }
  try {
    const bytes = await localBytes(args[1], 8 * 1024 * 1024, true);
    if ("sha256:" + createHash("sha256").update(bytes).digest("hex") !== args[3]) {
      io.err("The history differs from the trusted capture.");
      return 1;
    }
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const value = parseJson(text) as McpMandateHistory;
    const result = verifyMcpMandateHistory(value);
    if (result.status === "invalid" || canonicalJson(value) !== text) throw Error();
    io.out(JSON.stringify(result));
    return result.ok ? 0 : 1;
  } catch {
    io.err("Supply one canonical local history up to 8 MiB in a regular file with no links.");
    return 2;
  }
}

async function singleReceipt(raw: string[], io: CliIo) {
  const together = raw.at(-1) === "--issue-together";
  const args = together ? raw.slice(0, -1) : raw;
  const target = args[7];
  const agentRule = target === "agent" && args.length === 10 && args[8] === "--agent-rule"
    ? args[9] === "inherit" ? "inherit" : McpAgentRequirement.safeParse(args[9]).data : undefined;
  const task = target === "task" && args.length === 10 && args[8] === "--inputs";
  const grouped = args.length === 11 && args[10] === "--allow-grouped";
  const once = args.length === 13 && args[12] === "--once-per-tool";
  const inputs = (args.length === 12 || once) && args[10] === "--inputs";
  const match = args.length === 8 || args.length === 10 || grouped || inputs;
  const limit = args[9] === "none" ? null : Number(args[9]);
  if ((together && !(task || (target === "key" && inputs && once))) ||
      (!match && args.length !== 4) || args[2] !== "--expect" ||
      args.some((s, i) => i % 2 === 1 && (!s || s.startsWith("-"))) ||
      (match && (args[4] !== "--read-list" || args[6] !== "--target" ||
        (target === "key"
          ? args[8] !== "--grants" || (once && limit === null) || (limit !== null && (!/^[1-9][0-9]{0,4}$/.test(args[9]!) || limit > MCP_READ_GRANT_MAX))
          : !task && !agentRule && (args.length !== 8 || (target !== "agent" && target !== "client")))))) {
    io.err(USAGE);
    return 2;
  }
  try {
    const input = { bytes: await localBytes(args[1]!, MCP_RECEIPT_BYTES, true), expected: args[3]! };
    if (task) {
      const read = async (i: number, n: number) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(await localBytes(args[i]!, n, true));
      const result = await verifyMcpOAuthTicketReceipt(input, {
        readList: await read(5, MCP_READ_LIST_BYTES), readInputs: await read(9, MCP_FIXED_INPUT_BYTES),
        ...(together && { issueTogether: true }),
      });
      io.out(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 1;
    }
    let selection: McpReceiptExpectation | undefined;
    if (target === "key" || target === "agent" || target === "client") {
      const readList = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(await localBytes(args[5]!, MCP_READ_LIST_BYTES, true));
      const readInputs = inputs ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(await localBytes(args[11]!, MCP_FIXED_INPUT_BYTES, true)) : undefined;
      selection = target === "key"
        ? { target, readList, readGrantLimit: limit, ...(once && { oncePerTool: true }), ...(together && { issueTogether: true }), ...(grouped ? { allowGrouped: true } : {}), ...(inputs ? { readInputs } : {}) }
        : target === "agent" ? { target, readList, ...(agentRule && { agentRule }) } : { target, readList };
    }
    const result = await verifyMcpReceipt(input, selection);
    io.out(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } catch {
    io.err("Use regular local files with no links. Limit receipts to 544 KiB, read lists to 24 KiB and input JSON to 8 KiB.");
    return 2;
  }
}

async function agentReceipts(args: string[], io: CliIo) {
  const withList = args.length === 12 && args[10] === "--read-list";
  const rule = McpAgentRule.safeParse(args[9]);
  if ((args.length !== 10 && !withList) || args[2] !== "--expect" || args[4] !== "--workspace" ||
      args[6] !== "--expect-workspace" || args[8] !== "--rule" || !rule.success ||
      args.some((s, i) => i % 2 === 1 && (!s || s.startsWith("-")))) {
    io.err(USAGE);
    return 2;
  }
  try {
    const [agent, workspace, list] = await Promise.all([
      localBytes(args[1]!, MCP_RECEIPT_BYTES, true),
      localBytes(args[5]!, MCP_RECEIPT_BYTES, true),
      withList ? localBytes(args[11]!, MCP_READ_LIST_BYTES, true) : undefined,
    ]);
    const result = await verifyMcpAgentReceipts(
      { bytes: workspace, expected: args[7]! }, { bytes: agent, expected: args[3]! },
      { rule: rule.data, ...(list && { readList: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(list) }) },
    );
    io.out(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } catch {
    io.err("Use local files without links. Limit receipts to 544 KiB each and the read list to 24 KiB.");
    return 2;
  }
}

async function receipts(args: string[], io: CliIo) {
  const gate = args.length === 9 && args[8] === "--no-expansion";
  if ((args.length !== 8 && !gate) || args[2] !== "--from" || args[4] !== "--later" || args[6] !== "--to" ||
      [1, 3, 5, 7].some(i => !args[i] || args[i]!.startsWith("-"))) {
    io.err(USAGE);
    return 2;
  }
  try {
    const result = await compareMcpReceipts(
      { bytes: await localBytes(args[1]!, MCP_RECEIPT_BYTES, true), expected: args[3]! },
      { bytes: await localBytes(args[5]!, MCP_RECEIPT_BYTES, true), expected: args[7]! },
    );
    const ok = result.ok && (!gate || (result.mayExpand.length === 0 && result.skippedRevisions === 0 &&
      !result.agentCredentials?.mayExpand && !result.ticketRules?.mayExpand.length &&
      !result.underlying?.mayExpand.length && !result.underlying?.relaxesSafety));
    io.out(JSON.stringify({ ...result, ok, verified: result.ok, noExpansionRequired: gate }, null, 2));
    return ok ? 0 : 1;
  } catch {
    io.err("Could not read both local MCP receipts. Use regular files without links up to 544 KiB each.");
    return 2;
  }
}

async function guide(args: string[], io: CliIo) {
  const check = args[6] === "--check";
  const flags = ["--guide-mcp", "--listing", "--instructions", ...(check ? ["--check", "--expect"] : ["--out"])];
  if (args.length !== flags.length * 2 || flags.some((flag, i) =>
    args[2 * i] !== flag || !args[2 * i + 1] || args[2 * i + 1]!.startsWith("-"))) {
    io.err(USAGE);
    return 2;
  }
  try {
    const [input, listing, body] = await Promise.all([
      localJson(args[1]!), localJson(args[3]!), localBytes(args[5]!, MCP_GUIDE_BYTES),
    ]);
    const instructions = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
    if (check) {
      const candidate = await localBytes(args[7]!, MCP_GUIDE_BYTES);
      const result = await verifyMcpGuide(input, { listing, instructions, candidate, expect: args[9]! });
      io.out(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 1;
    }
    const result = await prepareMcpGuide(input, { listing, instructions });
    if (!result.ok) {
      io.out(JSON.stringify(result, null, 2));
      return 1;
    }
    const { text, ...report } = result;
    await writeFile(args[7]!, text, { mode: 0o600, flag: "wx" });
    io.out(JSON.stringify({ ...report, reproduced: false }, null, 2));
    return 0;
  } catch {
    io.err("Use local manifest and listing JSON, a UTF-8 workflow, and a new output file or a complete review record.");
    return 2;
  }
}

async function review(args: string[], io: CliIo) {
  const paths = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!;
    const value = args[i + 1];
    if (!["--mcp", "--listing", "--previous", "--previous-listing"].includes(key) || !value || value.startsWith("-") || paths.has(key)) {
      io.err(USAGE);
      return 2;
    }
    paths.set(key, value);
  }
  try {
    const load = (key: string) => paths.has(key) ? localJson(paths.get(key)!) : undefined;
    const [manifest, listing, previous, previousListing] = await Promise.all([
      load("--mcp"), load("--listing"), load("--previous"), load("--previous-listing"),
    ]);
    const result = await reviewMcpProduct(manifest, { listing, previous, previousListing });
    io.out(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } catch {
    io.err("Could not review the local MCP inputs. Use valid UTF-8 JSON files under 4 MiB.");
    return 2;
  }
}

async function sources(args: string[], io: CliIo) {
  const report = args[8] === "--out";
  const check = args[report ? 10 : 8] === "--check";
  if (args.length !== (report ? 10 : 8) + Number(check) ||
      args[2] !== "--from" || args[4] !== "--later" || args[6] !== "--to" ||
      [1, 3, 5, 7, ...(report ? [9] : [])].some(i => !args[i] || args[i]!.startsWith("-"))) {
    io.err(USAGE);
    return 2;
  }
  try {
    const result = await compareMcpSources(
      { bytes: await localBytes(args[1]!, MCP_SOURCE_BYTES, true), expected: args[3]! },
      { bytes: await localBytes(args[5]!, MCP_SOURCE_BYTES, true), expected: args[7]! },
    );
    if (!result.ok) {
      io.out(JSON.stringify(result));
      return 1;
    }
    if (report) await writeFile(args[9]!, JSON.stringify(result.report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    const { summary } = result.report;
    const ok = !check || summary.identical;
    io.out(JSON.stringify({ ok, verified: true, identicalRequired: check, ...summary }, null, 2));
    return ok ? 0 : 1;
  } catch {
    io.err("Use two regular, unlinked local manifests up to 4 MiB each and a new file for an optional private report.");
    return 2;
  }
}

async function adoption(args: string[], io: CliIo) {
  const pilot = args[0] === "--pilot-mcp";
  const prepare = pilot || args[0] === "--prepare-mcp";
  const guarded = pilot && args[6] === "--read-ticket";
  const flags = pilot ? ["--pilot-mcp", "--plan", "--only", ...(guarded ? ["--read-ticket"] : []), "--listing", "--out"] :
    prepare ? ["--prepare-mcp", "--plan", "--listing", "--out"] : ["--plan-mcp"];
  if (args.length !== flags.length * 2 || flags.some((key, i) =>
    args[i * 2] !== key || !args[i * 2 + 1] || (key !== "--only" && args[i * 2 + 1]!.startsWith("-")))) {
    io.err(USAGE);
    return 2;
  }
  try {
    const input = await localJson(args[1]!);
    if (!prepare) {
      const planned = await planMcpAdoption(input);
      io.out(JSON.stringify(planned.ok ? planned.plan : planned, null, 2));
      return planned.ok ? 0 : 1;
    }
    const plan = await localJson(args[3]!);
    const listing = await localJson(args.at(-3)!);
    const result = pilot ? await prepareMcpPilot(input, plan, listing, args[5]!.split(","),
      guarded ? McpReadTicket.parse(args[7]) : undefined) :
      await prepareMcpAdoption(input, plan, listing);
    if (!result.ok) {
      io.out(JSON.stringify(result, null, 2));
      return 1;
    }
    const data = JSON.stringify(result.candidate, null, 2) + "\n";
    if (Buffer.byteLength(data) > 4 * 1024 * 1024) throw new Error();
    await writeFile(args.at(-1)!, data, { mode: 0o600, flag: "wx" });
    io.out(JSON.stringify(result.report, null, 2));
    return 0;
  } catch {
    io.err("Use local UTF-8 JSON inputs under 4 MiB and a new writable output path for the candidate.");
    return 2;
  }
}

async function stage(args: string[], io: CliIo) {
  const mode = args[0]!;
  const verify = mode !== "--record-mcp" && args.includes("--check");
  const output = verify ? ["--check", "--expect"] : ["--out"];
  const extra = mode === "--stage-mcp" ? ["--transport", ...output] :
    mode === "--upgrade-mcp" ? ["--previous", "--previous-listing", "--from", ...output] : [];
  const flags = [mode, "--listing", "--registry", ...extra];
  if (args.length !== flags.length * 2 || flags.some((flag, i) =>
    args[2 * i] !== flag || !args[2 * i + 1] || args[2 * i + 1]!.startsWith("-"))) {
    io.err(USAGE);
    return 2;
  }
  try {
    const [manifest, listing, registry] = await Promise.all([
      localJson(args[1]!), localJson(args[3]!), localJson(args[5]!, MCP_REGISTRY_BYTES),
    ]);
    if (mode === "--record-mcp") {
      const result = await recordMcpRelease(manifest, { listing, registry });
      io.out(JSON.stringify(result.ok ? result.report : result, null, 2));
      return result.ok ? 0 : 1;
    }
    const inputs = mode === "--upgrade-mcp" ? {
      mode: "upgrade" as const, listing, registry,
      previous: await localJson(args[7]!), previousListing: await localJson(args[9]!), from: args[11]!,
    } : { mode: "stage" as const, listing, registry, transport: args[7] };
    if (verify) {
      const checked = await verifyMcpProposal(manifest, {
        ...inputs, candidate: await localJson(args.at(-3)!, MCP_REGISTRY_BYTES), expect: args.at(-1)!,
      });
      io.out(JSON.stringify(checked.ok ? checked.report : checked, null, 2));
      return checked.ok ? 0 : 1;
    }
    const result = inputs.mode === "upgrade" ? await upgradeMcpProduct(manifest, inputs) : await stageMcpProduct(manifest, inputs);
    if (!result.ok) {
      io.out(JSON.stringify(result, null, 2));
      return 1;
    }
    await writeFile(args.at(-1)!, JSON.stringify(result.candidate, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    io.out(JSON.stringify(result.report, null, 2));
    return 0;
  } catch {
    io.err("Use local JSON inputs up to 4 MiB each, registries up to 16 MiB each and a new path for --out.");
    return 2;
  }
}

/** The CLI without the process: returns the exit code. */
export async function runCli(args: string[], io: CliIo): Promise<number> {
  if (args[0] === "--compare-mcp-sources") return sources(args, io);
  if (args[0] === "--plan-mcp-evidence" || args[0] === "--check-mcp-evidence") return evidence(args, io);
  if (args.includes("-h") || args.includes("--help")) {
    io.out(USAGE);
    return 0;
  }
  if (args[0] === "--check-mcp-agent") return agentReceipts(args, io);
  if (args[0] === "--check-mcp-receipt") return singleReceipt(args, io);
  if (args[0] === "--check-mcp-mandate-history") return mandateHistory(args, io);
  if (args[0] === "--compare-mcp-receipts") return receipts(args, io);
  if (args[0] === "--init-mcp-store") {
    if (args.length !== 4 || args[2] !== "--out" || args[3]!.startsWith("-")) { io.err(USAGE); return 2; }
    try {
      await scaffoldMcpStore(args[1]!, args[3]!);
      io.out("Created a local " + args[1] + " MCP command store starter");
      return 0;
    } catch {
      io.err("Choose d1, postgres or convex and supply a new writable directory.");
      return 2;
    }
  }
  if (args[0] === "--init-mcp-worker" || args[0] === "--init-mcp-postgres") {
    if (args.length !== 8 || args[2] !== "--origin" || args[4] !== "--issuer" ||
        args[6] !== "--out" || args[7]!.startsWith("-")) { io.err(USAGE); return 2; }
    try {
      const postgres = args[0] === "--init-mcp-postgres";
      await scaffoldMcp(args[1]!, args[3]!, args[7]!, postgres
        ? { postgresIssuer: args[5]! } : { workerIssuer: args[5]! });
      io.out("Created the private MCP " + (postgres ? "PostgreSQL" : "Worker") + " starter for " + args[1]);
      return 0;
    } catch {
      io.err("Use a non-reserved slug, separate public HTTPS origins and a new writable directory.");
      return 2;
    }
  }
  if (args[0] === "--init-mcp" || args[0] === "--init-mcp-local") {
    if (args.length !== 6 || args[2] !== "--origin" || args[4] !== "--out" || args[5]!.startsWith("-")) { io.err(USAGE); return 2; }
    try {
      await scaffoldMcp(args[1]!, args[3]!, args[5]!, args[0] === "--init-mcp-local");
      io.out("Created the local MCP starter for " + args[1]);
      return 0;
    } catch {
      io.err("Use a non-reserved app slug, a canonical public HTTPS origin and a new writable directory.");
      return 2;
    }
  }
  if (args[0] === "--plan-mcp" || args[0] === "--prepare-mcp" || args[0] === "--pilot-mcp") return adoption(args, io);
  if (args[0] === "--package-mcp-worker") return ownerPackage(args, io, USAGE);
  if (args[0] === "--compose-mcp") return compose(args, io, USAGE);
  if (["--stage-mcp", "--record-mcp", "--upgrade-mcp"].includes(args[0]!)) return stage(args, io);
  if (args[0] === "--guide-mcp") return guide(args, io);
  if (args[0] === "--mcp") return review(args, io);
  const positional = args.filter((a) => !a.startsWith("-"));
  if (positional.length > 1 || positional.length !== args.length) {
    io.err(USAGE);
    return 2;
  }
  const target = positional[0] ?? "admetos.app.json";
  let result: ManifestResult;
  try {
    result = await loadManifest(target, io.fetch);
  } catch (e) {
    io.err(`err ${target}: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  if (result.ok) {
    io.out(`ok  ${result.manifest.id}: manifest valid`);
    return 0;
  }
  for (const p of result.problems) io.err(`err ${p}`);
  return 1;
}
