import { z } from "zod";
import { esc } from "./pages.js";
import { shell } from "./dashboard.js";
import type { WorkspaceView } from "./products.js";
import { at, bars, callout, facts, figure, kpis, panel, primaryLink, row, rows, segmented, stateWord, view } from "./ui.js";

export interface PoggleMeterSource {
  overview(user: string, org: string, minutes: number): Promise<unknown>;
}

const count = z.number().int().nonnegative().safe();
const channels = ["browser", "agent", "mcp", "product", "system"] as const;
const signals = [
  "planned",
  "claims",
  "expired",
  "blocks",
  "submissions",
  "autoAccepted",
  "reviewAccepted",
  "reviewEntries",
  "returned",
  "invalidated",
  "passed",
  "failed",
  "held",
  "matched",
  "mismatch",
  "incidentsOpened",
  "incidentsAcknowledged",
  "incidentsResolved",
  "incidentsRecovered",
  "incidentsStopped",
  "effectsVerified",
  "effectsRefuted",
  "effectsUnknown",
  "toolUnknown",
  "rolloutHalted",
  "deliveryHolds",
  "tokens",
  "cents",
  "missingUsage",
  "readerUnknown",
  "readerMicros",
] as const;
const totals = z.strictObject({
  calls: count,
  errors: count,
  denied: count,
  conflicts: count,
  replays: count,
  p95UpperMs: count.max(60000).nullable(),
  traffic: z.record(z.enum(channels), count),
  signals: z.record(z.enum(signals), count),
});
const report = z.strictObject({
  schema: z.literal("poggle.workspace-meters/1"),
  org: z.string(),
  minutes: count,
  end: count,
  at: count,
  status: z.enum(["matched", "waiting", "review", "empty"]),
  matched: count,
  unobserved: count,
  outstanding: count,
  discrepancies: count,
  p95DelayMs: count.nullable(),
  values: totals.optional(),
});
type Report = z.infer<typeof report>;
const minute = 60000;
const periods = [60, 360, 1440] as const;
export function meterPeriod(raw?: string) {
  return periods.find((p) => String(p) === raw) ?? 60;
}

/** Check the response independently and only render an exact, recent scope.
 * Do not log the remote value or the provider exception. */
export async function readPoggleMeters(
  source: PoggleMeterSource | undefined,
  user: string,
  org: string,
  minutes: number,
  now = Date.now,
): Promise<Report | undefined> {
  if (!source || !periods.some((p) => minutes === p)) return;
  try {
    const parsed = report.safeParse(await source.overview(user, org, minutes));
    if (!parsed.success) return;
    const r = parsed.data;
    const stamp = now();
    if (
      r.org !== org ||
      r.minutes !== minutes ||
      r.end % minute ||
      r.end > stamp ||
      stamp - r.end >= 2 * minute ||
      r.at < r.end ||
      r.at > stamp + 5000 ||
      stamp - r.at > minute ||
      r.unobserved + r.outstanding + r.discrepancies + r.matched !== minutes ||
      (r.matched === 0) !== (r.p95DelayMs === null) ||
      (r.p95DelayMs ?? 0) > (minutes + 2) * minute ||
      r.status !== (r.discrepancies ? "review" : r.outstanding ? "waiting" : r.matched ? "matched" : "empty") ||
      (r.status === "matched") !== !!r.values
    )
      return;
    if (r.values) {
      const { traffic, signals, calls, errors, conflicts, denied, replays, p95UpperMs } = r.values;
      if (
        errors + conflicts + denied > calls ||
        replays > calls ||
        channels.reduce((sum, k) => sum + traffic[k], 0) !== calls ||
        !Number.isSafeInteger(signals.autoAccepted + signals.reviewAccepted) ||
        (calls === 0
          ? p95UpperMs !== null
          : ![25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000].includes(p95UpperMs ?? 0))
      )
        return;
    }
    return r;
  } catch {
    return;
  }
}

const fmt = new Intl.NumberFormat("en-US");
const units = (n: number) => fmt.format(n);
const quantity = (n: number, noun: string) => units(n) + " " + noun + (n === 1 ? "" : "s");
const dollars = (n: number, digits = 2) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }).format(n);
const counter = (title: string, n: number, note?: string) =>
  row({ title, valueHtml: figure(units(n)), metaHtml: note ? [note] : [] });
function headline(r: Report) {
  if (r.status === "empty") return "No receipts in this period";
  if (r.status === "waiting") return "Waiting for receipt confirmation";
  if (r.status === "review") return "Receipt comparison needs attention";
  return "Receipts matched";
}
function receipts(r: Report | undefined) {
  if (!r)
    return callout(
      "Admetos could not confirm this workspace’s history. Refresh this page or open Monitoring in Poggle.",
      "warn",
    );
  const label = headline(r);
  const tone = r.status === "matched" ? "good" : r.status === "empty" ? "neutral" : "warn";
  const note = {
    matched: "Totals cover matched minutes only. A match confirms receipt of metrics.",
    empty: "Neither service recorded a window. This does not establish uptime or prove there was no work.",
    waiting: "Some windows still need acknowledgement. Refresh after the next minute closes. Totals are withheld.",
    review:
      "The histories disagree. Open Receipt comparison in Poggle and retain the affected period for review. Totals are withheld.",
  };
  return panel({
    id: "receipts",
    label: "Collection",
    note: "UTC",
    bodyHtml:
      rows(
        row({
          title: label,
          metaHtml: [at(r.end - r.minutes * minute) + " to " + at(r.end)],
          valueHtml: stateWord(units(r.matched) + " matched", tone),
        }),
      ) +
      facts([
        { label: "Unobserved minutes", valueHtml: figure(units(r.unobserved)) },
        { label: "Waiting", valueHtml: figure(units(r.outstanding)) },
        { label: "Discrepancies", valueHtml: figure(units(r.discrepancies)) },
        { label: "Receipt delay p95", valueHtml: r.p95DelayMs === null ? "—" : figure(units(r.p95DelayMs), "ms") },
      ]),
    footHtml: note[r.status],
  });
}

function overview(values: z.infer<typeof totals>, incidents: string) {
  const { calls, errors, denied, conflicts, p95UpperMs, traffic, signals: s } = values;
  const accepted = s.autoAccepted + s.reviewAccepted;
  const warning =
    s.mismatch ||
    s.toolUnknown ||
    s.effectsRefuted ||
    s.readerUnknown ||
    s.rolloutHalted ||
    s.deliveryHolds ||
    (calls && errors * 100 >= calls);
  const activity = kpis([
    { label: "Calls", value: units(calls), note: "Across all routes" },
    { label: "Accepted", value: units(accepted), note: units(s.reviewAccepted) + " after review" },
    {
      label: "Service errors",
      value: units(errors),
      tone: errors ? "warn" : "neutral",
      note: calls ? ((errors / calls) * 100).toFixed(2) + "% of calls" : "No calls",
    },
    { label: "Latency p95", value: p95UpperMs ? units(p95UpperMs) + " ms" : "—", note: "Bucket upper bound" },
  ]);
  const names = { browser: "Browser", agent: "Project API", mcp: "MCP", product: "Products", system: "System" };
  return (
    activity +
    (warning
      ? callout(
          "Some activity needs review. Check the incident history and the affected work before continuing.",
          "warn",
          primaryLink("View incidents", incidents),
        )
      : "") +
    panel({
      id: "traffic",
      label: "Requests",
      bodyHtml:
        bars(
          channels.map((k) => ({ label: names[k], value: traffic[k], display: units(traffic[k]) })),
          "Calls by channel",
        ) +
        facts([
          { label: "Access denied", valueHtml: figure(units(denied)) },
          { label: "Conflicts", valueHtml: figure(units(conflicts)) },
          { label: "Replays", valueHtml: figure(units(values.replays)) },
        ]),
    }) +
    panel({
      id: "decisions",
      label: "Work and verification",
      note: "Events",
      bodyHtml: rows(
        counter("Planned", s.planned, quantity(s.claims, "claim") + " · " + quantity(s.expired, "lease") + " expired") +
          counter(
            "Submissions",
            s.submissions,
            quantity(s.blocks, "block") + " · " + quantity(s.invalidated, "invalidation"),
          ) +
          counter("Checks passed", s.passed, units(s.failed) + " failed · " + units(s.held) + " held") +
          counter(
            "Sent to review",
            s.reviewEntries,
            units(s.reviewAccepted) + " accepted after review · " + units(s.returned) + " returned",
          ) +
          counter("Reproductions matched", s.matched, units(s.mismatch) + " disagreed"),
      ),
      footHtml:
        "The same task can appear in several counts. Check the live result in Poggle before relying on an acceptance.",
    }) +
    panel({
      id: "incidents",
      label: "Incidents and effects",
      bodyHtml: rows(
        row({
          title: "Incidents opened",
          href: incidents,
          valueHtml: figure(units(s.incidentsOpened)),
          metaHtml: [
            units(s.incidentsAcknowledged) + " acknowledged",
            units(s.incidentsRecovered) + " recovered",
            units(s.incidentsResolved) + " resolved",
            units(s.incidentsStopped) + " stopped",
          ],
        }) +
          counter(
            "Effects confirmed",
            s.effectsVerified,
            units(s.effectsRefuted) + " contradicted · " + units(s.effectsUnknown) + " unknown",
          ) +
          counter(
            "Unconfirmed tool calls",
            s.toolUnknown,
            quantity(s.rolloutHalted, "rollout") + " halted · " + quantity(s.deliveryHolds, "delivery hold"),
          ),
      ),
    }) +
    panel({
      id: "usage",
      label: "Reported usage",
      note: "USD",
      bodyHtml: rows(
        row({
          title: "Runner cost",
          valueHtml: figure(dollars(s.cents / 100)),
          metaHtml: [quantity(s.tokens, "token"), quantity(s.missingUsage, "report") + " missing usage"],
        }) +
          row({
            title: "Evidence reader estimate",
            valueHtml: figure(dollars(s.readerMicros / 1000000, 6)),
            metaHtml: [quantity(s.readerUnknown, "charge") + " unconfirmed"],
          }),
      ),
      footHtml:
        s.missingUsage || s.readerUnknown
          ? "Some usage is unconfirmed. Review the individual records before estimating cost."
          : "Usage reflects recorded activity. Check billing separately.",
    })
  );
}

export async function poggleHealth(
  { owner, space, picker }: WorkspaceView,
  source: PoggleMeterSource | undefined,
  user: string,
  minutes: number,
) {
  const data = await readPoggleMeters(source, user, space.id, minutes);
  const base = "/dashboard/products/poggle?org=" + encodeURIComponent(space.slug);
  const url = (m: number) => base + "&view=health&minutes=" + m;
  const target = (route: string) =>
    "https://poggle.admetos.si/auth/start?workspace=" +
    encodeURIComponent(space.id) +
    "&next=" +
    encodeURIComponent("/app/monitor" + route);
  const monitor = target("?minutes=" + minutes);
  const incidents = target("/incidents");
  const tools =
    segmented(
      periods.map((m) => ({ label: m / 60 + " h", href: url(m), current: minutes === m })),
      "Closed period",
    ) +
    '<a class="ui-btn rounded-control" href="' +
    esc(url(minutes)) +
    '">Refresh</a>';
  const links = panel({
    id: "next",
    label: "Workspace tools",
    bodyHtml: rows(
      (data?.values ? "" : row({ title: "Incident history", href: incidents })) +
        row({ title: "About workspace metrics", href: "https://docs.admetos.si/poggle/workspace-health" }),
    ),
  });
  return shell(
    "Poggle health",
    view({
      title: "Poggle health",
      answer: space.name + (data ? " · Checked " + new Date(data.at).toISOString().slice(11, 19) + " UTC" : ""),
      back: { label: "Poggle", href: base },
      attrs: "data-poggle-health",
      actionHtml: primaryLink("Open Monitoring", monitor),
      bodyHtml:
        '<div class="poggle-filters">' +
        picker +
        '<div class="poggle-interval">' +
        tools +
        "</div></div>" +
        receipts(data) +
        (data?.values ? overview(data.values, incidents) : "") +
        links,
      wide: true,
      stack: true,
    }),
    { org: space.slug, current: "products", owner, sensitive: true },
  );
}
