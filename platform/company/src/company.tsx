import {
  Avatar, Badge, DotGlobe, DotLoader, EmptyState, Grid2x2, Key, SegmentedControl, Spinner, Switch,
  Tooltip, Users, WorkspacePlug, ArrowUpRight, Bot, Home as OverviewIcon,
} from "./apollo";
import {
  AgentName,
  Navigation,
  Destination,
  nav,
  destinations,
  main,
  type Page,
  Ledger,
  Gate,
  n,
  Verdicts,
  Decisions,
} from "./overview";
import { createRoot } from "react-dom/client";
import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from "react";
import {
  type Cloud,
  type Agent,
  type Run,
  type EventRow,
  byDay,
  series,
  durations,
  relatedRun,
  related,
  belongs,
  rate,
  seconds,
  elapsed,
  time,
  date,
  day,
  money,
  reviewable,
  waiting,
  status,
  states,
  titleCase,
  triggerName,
  newest,
  completed,
} from "./model";
import { example, root, org, load, issue, agents, turns, request } from "./api";
import { Icon, Panel } from "./ui";
import { Integrations, Logo } from "./integrations";
import { History } from "./graph";
import { Editor } from "./editor";
const route = (): Page =>
  Object.hasOwn(nav, location.hash.slice(1))
    ? (location.hash.slice(1) as Page)
    : location.hash === "#runs"
      ? "telemetry"
      : "home";
const logo = new URL("admetos.png", root).href;
const when = (at: number) => date(new Date(at).toISOString(), true);
const measure = (value: number, name: string) =>
  name === "Spend" ? money(value) : value.toLocaleString("en-US");
type View = {
  panel:
    | "agent"
    | "run"
    | "review"
    | "new"
    | "edit"
    | "account"
    | "search"
    | "stop"
    | "summon"
    | "spaces"
    | "preview"
    | "skill"
    | "more"
    | "check"
    | "assess"
    | "registry"
    | "audit"
    | "grant"
    | "identity";
  id?: string;
  initial?: string;
};
function App() {
  const [data, set] = useState<Cloud>(),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  const current = useRef(0);
  const refresh = useCallback(async () => {
    const token = ++current.current;
    lock(true);
    try {
      const result = await load();
      if (token === current.current) {
        set(result);
        fail("");
      }
    } catch (e) {
      if (token === current.current) {
        fail(issue(e));
        set(undefined);
      }
    } finally {
      if (token === current.current) lock(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const update = (e: PageTransitionEvent) => {
      if (e.persisted) void refresh();
    };
    addEventListener("pageshow", update);
    return () => removeEventListener("pageshow", update);
  }, [refresh]);
  return data ? (
    <Home data={data} refresh={refresh} loading={busy} />
  ) : (
    <main className="center">
      <img width="30" height="30" src={logo} alt="Admetos" />
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button className="soft" onClick={refresh}>
            Retry
          </button>
          {!example && <a href="/dashboard/workspaces">Choose another workspace</a>}
        </>
      ) : (
        <div className="cloud-loading" role="status"><DotLoader pattern="Orbit" speed={52} /><span>Loading agents…</span></div>
      )}
    </main>
  );
}
const mode = {
  propose: "Suggest only",
  act_with_approval: "Use approval rules",
  act: "Act within policy",
};
const moneyToday = (a: Agent, d: Cloud) =>
  a.usage.day === day(d.asOf) ? a.usage.microsToday : 0;
function SignIns({ data, asOf }: { data: NonNullable<Cloud["signIns"]>; asOf: string }) {
  const [mode, change] = useState("Sign-ins");
  const [chosen, select] = useState("");
  const points = series(data.filter(x => x.success === (mode === "Sign-ins")), asOf, 7);
  const picked = points.find(x => x.key === chosen);
  return (
    <section className="activity accountActivity">
      <div className="line">
        <SegmentedControl
          aria-label="Account activity" variant="tray" size="sm" value={mode}
          options={["Sign-ins","Failed attempts"].map(value => ({value,label:value}))}
          onChange={value => { change(value); select(""); }}
        />
        <small>7 days</small>
      </div>
      <div className="total">
        <span>{picked?.count ?? points.reduce((t, x) => t + x.count, 0)}</span>
        {picked ? (
          <button className="soft" onClick={() => select("")}>
            {date(chosen)}
            <Icon name="x" />
          </button>
        ) : (
          <small>
            {date(points[0].key)} to {date(points.at(-1)!.key)} · UTC
          </small>
        )}
      </div>
      <History
        data={points}
        metric={mode}
        chosen={chosen}
        select={(k) => {
          select(k);
        }}
        compare={false}
      />
    </section>
  );
}

function Home({
  data: d,
  refresh,
  loading,
}: {
  data: Cloud;
  refresh: () => Promise<void>;
  loading: boolean;
}) {
  const [page, setPage] = useState<Page>(route),
    [stack, open] = useState<View[]>([]),
    [err, fail] = useState(""),
    [busy, lock] = useState(false),
    [notice, tell] = useState("");
  const [span, period] = useState(14),
    [compare, vs] = useState(false),
    [chosen, select] = useState(""),
    [filter, narrow] = useState(""),
    [who, choose] = useState(""),
    [q, search] = useState(""),
    [count, limit] = useState(12),
    [metric, metricSet] = useState("Tool calls");
  const [dataset, switchData] = useState("");
  const [extra, more] = useState<Run[]>([]);
  const list = d.residents,
    view = stack.at(-1),
    p = view?.panel;
  const focus = (id?: string) =>
    list.find((x) => x.id === id || (!!id && x.agentId === id));
  const a = focus(view?.id);
  const rows = [
    ...d.runs,
    ...extra.filter((x) => !d.runs.some((y) => x.turn.id === y.turn.id)),
  ].sort(newest);
  const r = p === "run" ? rows.find((r) => r.turn.id === view?.id) : undefined;
  const pending = d.items.filter(reviewable);
  const item = d.items.find((x) => x.id === view?.id);
  const base = "/orgs/" + org;
  const decisions = d.items.filter((x) => !!x.approval);
  const active = d.sources.runtime && !(d.incomplete && !list.length);
  const push = (v: View) => {
    fail("");
    tell("");
    open((s) => [...s, v]);
  };
  const change = (v?: View) => {
    fail("");
    tell("");
    open(v ? [v] : []);
  };
  const inspect = (id: string) => push({ panel: "agent", id });
  const inspectRun = (r: Run) => push({ panel: "run", id: r.turn.id });
  function reset() {
    switchData("");
    select("");
    narrow("");
    choose("");
    limit(12);
    search("");
    metricSet("Tool calls");
    vs(false);
  }
  function go(next: Page) {
    reset();
    change();
    setPage(next);
    if (location.hash !== "#" + next) history.pushState(null, "", "#" + next);
    window.scrollTo(0, 0);
    document.querySelector("main.page")?.scrollTo(0, 0);
  }
  useEffect(() => {
    const pop = () => {
      setPage(route());
      change();
      reset();
    };
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!view) {
          search("");
          push({ panel: "search" });
        }
      }
    };
    addEventListener("popstate", pop);
    addEventListener("keydown", key);
    return () => {
      removeEventListener("popstate", pop);
      removeEventListener("keydown", key);
    };
  }, [view]);
  useEffect(() => {
    if (!notice || view) return;
    const timer = setTimeout(() => tell(""), 4000);
    return () => clearTimeout(timer);
  }, [notice, view]);
  useEffect(() => {
    if (!example && !view && !loading && d.sources.runtime) {
      const t = setInterval(
        () => {
          if (!document.hidden) void refresh();
        },
        list.some((a) => a.running || a.pending) ? 8000 : 60000,
      );
      return () => clearInterval(t);
    }
  }, [d, loading, view]);
  useEffect(() => {
    if (!a || p !== "agent" || example) return;
    let stale = false;
    turns(a.id)
      .then((t) => {
        if (!stale)
          more((before) => [...before.filter((v) => v.agent !== a.id), ...t]);
      })
      .catch(() => {
        if (!stale) fail("Couldn’t load this agent’s runs.");
      });
    return () => {
      stale = true;
    };
  }, [p, a?.id, d]);
  async function command(c: Record<string, unknown>) {
    if (busy || loading) return;
    lock(true);
    fail("");
    tell("");
    try {
      const reply = (await agents(c)) as { resident?: Agent; queued?: boolean };
      const id = reply.resident?.id || String(c.id);
      await refresh();
      change({ panel: "agent", id });
      if (c.op === "summon")
        tell(
          reply.queued
            ? example
              ? "Test run recorded."
              : "Run queued."
            : "Run wasn’t queued.",
        );
      if (c.op === "create") tell("Draft saved.");
      if (c.op === "update") tell("Changes saved.");
    } catch (e) {
      fail(issue(e));
    } finally {
      lock(false);
    }
  }
  const state = (a: Agent, move: string) =>
    command({ op: "move", move, id: a.id, version: a.version });
  const scope = rows.filter(
    (r) => (!who || r.agent === who) && (!filter || r.turn.state === filter),
  );
  const chartMetric = page === "usage" ? "Spend" : metric;
  const days = byDay(scope, d.asOf, span, chartMetric);
  const total = days.reduce((n, d) => n + d.count, 0),
    prior = days.reduce((n, d) => n + d.previous, 0);
  const range = scope.filter((r) => {
    const k = day(new Date(r.turn.startedAt).toISOString());
    return chosen ? k === chosen : k >= days[0].key && k <= days.at(-1)!.key;
  });
  const choice = pending[0],
    requester = focus(choice?.agent);
  const create = (
    <button
      className="primary"
      onClick={() => {
        select("");
        push({ panel: "new" });
      }}
    >
      <Icon name="plus" />
      New agent
    </button>
  );
  const entries = d.evaluations?.entries ?? [];
  const grades = entries.reduce(
    (tot, x) => ({
      passed: tot.passed + x.passed,
      failed: tot.failed + x.failed,
    }),
    { passed: 0, failed: 0 },
  );
  const assessment = (a: Agent) => entries.find((e) => belongs(e, a));
  const assessed = entries.find((e) => e.id === view?.id);
  const checks = d.items.filter((x) => x.group === "Checks");
  const events = d.items.filter(
    (x) => x.group === "Events" || x.group === "Checks",
  );
  const registered = d.agents;
  const dir = d.registry?.entries ?? [];
  const federated = dir.find((x) => x.id === view?.id);
  const local =
    federated &&
    list.find((a) => federated.records.some((r) => r.urn === a.urn));
  const grade =
    federated &&
    entries.find(
      (e) =>
        e.id === federated.id ||
        e.urns.some((urn) => federated.records.some((r) => r.urn === urn)),
    );
  const auditRecord = d.audit?.rows.find((x) => x.id === view?.id);
  const installation = d.installations?.find((x) => x.appId === view?.id);
  const options: Record<string, string[]> = {
    agents: [
      "Hosted agents",
      ...(d.manager ? ["Across apps"] : []),
      "Registered identities",
    ],
    telemetry: [
      "Execution traces",
      ...(d.manager ? ["Workspace events", "Audit history"] : []),
    ],
    evaluations: d.manager ? ["By agent", "Recent checks"] : ["By agent"],
    access: [
      "Pending approvals",
      ...(d.usage ? ["Tool access"] : []),
      "Decision history",
    ],
    integrations: ["Connections", ...(d.manager ? ["Workspace apps"] : [])],
  };
  const choices = options[page] ?? [];
  const fallback =
    page === "access" && !pending.length && d.sources.approvals && d.usage
      ? "Tool access"
      : page === "agents" && !list.length && dir.length
        ? "Across apps"
        : page === "agents" && !list.length && registered.length
          ? "Registered identities"
          : page === "telemetry" && d.manager && !list.length && events.length
            ? "Workspace events"
            : page === "evaluations" && !entries.length && checks.length
              ? "Recent checks"
              : choices[0];
  const defaultView =
    page === "telemetry" && !rows.length && !events.length && d.audit
      ? "Audit history"
      : page === "integrations" && !d.sources.connections && !d.sources.composio && d.installations?.length
        ? "Workspace apps"
        : fallback;
  const datasetName = choices.includes(dataset) ? dataset : defaultView;
  const selectDataset = choices.length > 1 && (
    <div className="dataSelect">
      <SegmentedControl aria-label={nav[page] + " view"} variant="tray" size="md"
        value={datasetName!} options={choices.map(value => ({value,label:value}))}
        onChange={value => { reset(); switchData(value); }} />
    </div>
  );
  const identity =
    registered.find((x) => x.id === view?.id) ??
    (view?.id && d.usage?.agents.some((a) => a.agentId === view.id)
      ? {
          id: view.id,
          name: "Gateway identity",
          revoked: null,
          calls: d.usage.agents.find((a) => a.agentId === view.id)?.calls,
        }
      : undefined);
  const failed = checks.find((x) => x.state === "Failed");
  const matched = (x: EventRow) => list.find((a) => related(x, a));
  const evidenceByRun = new Map<string, EventRow[]>();
  for (const x of checks) {
    const run = relatedRun(x, rows, list);
    if (run)
      evidenceByRun.set(run.turn.id, [
        ...(evidenceByRun.get(run.turn.id) ?? []),
        x,
      ]);
  }
  const checkFor = (r: Run) => evidenceByRun.get(r.turn.id) ?? [];
  const checkLabel = (r: Run) => {
    const results = checkFor(r);
    return results.some((x) => x.state === "Failed")
      ? "Failed"
      : results.length
        ? "Passed"
        : "No check linked";
  };
  const inspectEvent = (x: EventRow) => push({ panel: "check", id: x.id });
  const stats = durations(range);
  const identityName = (id: string) =>
    focus(id)?.name || d.agents.find((x) => x.id === id)?.name;
  const drawAgent = (id: string, label?: string) => {
    const a = focus(id),
      seed = a?.agentId ?? id;
    return (
      <AgentName
        name={label || identityName(id) || id}
        seed={seed}
        color={d.agents.find((x) => x.id === seed)?.color}
        paused={a?.state === "paused" || a?.state === "stopped"}
      />
    );
  };
  const agentName = (r: Run) => identityName(r.agent) ?? "Agent";
  const problem =
    d.incomplete && !list.length
      ? "Agent service unavailable."
      : "Agent hosting isn’t connected.";
  const empty = (
    <EmptyState bare title="Create your first agent"
      icon={<Bot size={22} />} text="Choose what it can do and when you want to review its work."
      action={<div className="cluster controls">{create}
        <button className="soft" onClick={() => go("integrations")}>Connect an app</button>
      </div>} />
  );
  const noEvals = d.manager
    ? "Evaluation service unavailable."
    : "Evaluations require manager access.";
  const source = (x: EventRow) => matched(x)?.name || x.source;
  const toChecks = (items: EventRow[]) => (
    <Ledger
      label="Check history"
      limit={count}
      rows={items}
      id={(x) => x.id}
      open={inspectEvent}
      columns={[
        { title: "Check", get: (x) => x.title },
        { title: "Source", get: source, hide: "small" },
        {
          title: "Time",
          get: (x) => x.at,
          display: (x) => date(x.at, true),
          hide: "medium",
        },
        {
          title: "Result",
          numeric: true,
          get: (x) => x.state,
          display: (x) => <Gate result={x} />,
        },
      ]}
    />
  );
  const reports = (input: Run[], home = false) => (
    <Ledger
      label={home ? "Recent results" : "Traces"}
      limit={home ? 5 : count}
      rows={input}
      id={(r) => r.turn.id}
      open={inspectRun}
      empty="No matching runs."
      columns={
        home
          ? [
              { title: "Result", get: (r) => r.turn.note || agentName(r) },
              {
                title: "Agent",
                hide: "small",
                get: agentName,
                display: (r) => drawAgent(r.agent),
              },
              {
                title: "Started (UTC)",
                hide: "medium",
                get: (r) => r.turn.startedAt,
                display: (r) =>
                  date(new Date(r.turn.startedAt).toISOString()) +
                  " · " +
                  time(r.turn.startedAt),
              },
              {
                title: "Check",
                numeric: true,
                get: checkLabel,
                display: (r) => (
                  <span
                    className={
                      checkLabel(r) === "Failed"
                        ? "warn"
                        : checkLabel(r) === "Passed"
                          ? "accent"
                          : ""
                    }
                  >
                    {checkLabel(r)}
                  </span>
                ),
              },
            ]
          : [
              {
                title: "Agent",
                get: agentName,
                display: (r) => drawAgent(r.agent),
              },
              {
                title: "Started (UTC)",
                get: (r) => r.turn.startedAt,
                display: (r) =>
                  date(new Date(r.turn.startedAt).toISOString()) +
                  " · " +
                  time(r.turn.startedAt),
                hide: "small",
              },
              { title: "Execution", get: (r) => states[r.turn.state] },
              {
                title: "Calls",
                get: (r) => r.turn.toolCalls,
                numeric: true,
                hide: "medium",
              },
              {
                title: "Cost",
                get: (r) => r.turn.micros,
                display: (r) => money(r.turn.micros),
                numeric: true,
                hide: "medium",
              },
              {
                title: "Duration",
                get: (r) => elapsed(r) ?? Infinity,
                display: (r) =>
                  elapsed(r) === null && r.turn.state !== "running"
                    ? "Unknown"
                    : seconds(elapsed(r)),
                numeric: true,
              },
            ]
      }
    />
  );
  const evalLink = (a: Agent) => {
    const e = assessment(a);
    return (
      e && (
        <button
          className="row"
          onClick={() => push({ panel: "assess", id: e.id })}
        >
          <span>Evaluations</span>
          <small>
            {e.passed} of {e.passed + e.failed} passed
          </small>
          <Icon name="next" />
        </button>
      )
    );
  };
  function activity() {
    const selected = days.find((d) => d.key === chosen);
    const comparable =
      !d.incomplete &&
      rows.some(
        (r) => day(new Date(r.turn.startedAt).toISOString()) <= days[0].prior,
      );
    const comparing = compare && comparable;
    return (
      <section className="activity">
        <div className="line">
          {page === "usage" ? (
            <h2>Run cost</h2>
          ) : (
            <SegmentedControl aria-label="Chart metric" value={metric} size="sm" variant="tray"
              options={["Runs","Tool calls","Spend"].map(value => ({value,label:value}))}
              onChange={metricSet} />
          )}
          <div className="cluster">
            <SegmentedControl aria-label="Date range" value={String(span)} size="sm"
              options={[7,14,30].map(n => ({value:String(n),label:n+"d",ariaLabel:n+" days"}))}
              onChange={value => { period(Number(value)); vs(false); select(""); limit(12); }} />
            <Switch label="Compare" size="sm" checked={comparing} disabled={!comparable}
              title={comparable ? "Compare with the prior period" : "The prior period is incomplete"}
              onChange={e => vs(e.currentTarget.checked)} />
          </div>
        </div>
        <div className="total">
          <span>{measure(selected?.count ?? total, chartMetric)}</span>
          {selected ? (
            <button className="soft" onClick={() => select("")}>
              {date(chosen)}
              <Icon name="x" />
            </button>
          ) : (
            <small>
              {date(days[0].key)} – {date(days.at(-1)!.key)}
            </small>
          )}
          {comparing && (
            <small>
              Previous {measure(selected?.previous ?? prior, chartMetric)}
            </small>
          )}
        </div>
        <History
          data={days}
          compare={comparing}
          select={(k) => {
            select(k);
            limit(12);
          }}
          chosen={chosen}
          metric={chartMetric}
        />
        {d.incomplete && <small>Partial run history</small>}
      </section>
    );
  }
  function review(x: EventRow) {
    push({ panel: "review", id: x.id });
  }
  const inspector = (title: string, children: ReactNode) => (
    <Panel
      key={stack.length + String(view?.id) + p}
      title={title}
      close={() => {
        if (!busy) change();
      }}
      back={
        stack.length > 1 && !busy
          ? () => {
              fail("");
              tell("");
              open(stack.slice(0, -1));
            }
          : undefined
      }
    >
      {err && <p role="alert">{err}</p>}
      {notice && <p role="status">{notice}</p>}
      {children}
    </Panel>
  );
  function relates(x: EventRow, r: Run) {
    return (
      !!x.trace &&
      x.trace === r.turn.traceId &&
      !!x.agent &&
      focus(x.agent)?.id === r.agent
    );
  }
  function runStatus(r: Run) {
    const result = decisions.find((x) => relates(x, r));
    if (result && reviewable(result)) return "Needs approval";
    if (result?.state === "Approved") return "Approved";
    if (result?.state === "Declined") return "Declined";
    if (result?.state === "Cancelled") return "Cancelled";
    if (
      r.turn.state === "completed" &&
      r.effects.some((x) => x.state === "proposed")
    )
      return "Proposed";
    return states[r.turn.state];
  }
  function runRow(r: Run) {
    const t = r.turn;
    return (
      <button className="row entry" key={t.id} onClick={() => inspectRun(r)}>
        <span className="oneLine" title={focus(r.agent)?.name}>
          {focus(r.agent)?.name || "Agent"}
        </span>
        <small>{time(t.startedAt)}</small>
        <span>{runStatus(r)}</span>
        <small>{money(t.micros)}</small>
        <Icon name="next" />
      </button>
    );
  }
  function decisionRow(x: EventRow) {
    return (
      <button key={x.id} className="row decision" onClick={() => review(x)}>
        <span className="oneLine" title={x.title}>
          {x.title}
        </span>
        <span className={reviewable(x) ? "pending" : ""}>
          {reviewable(x)
            ? "Needs approval"
            : x.group === waiting
              ? "Expired"
              : x.state}
        </span>
        <Icon name="next" />
      </button>
    );
  }
  function agentDetail(a: Agent) {
    const recent = rows.filter((r) => r.agent === a.id),
      editable = a.instructions !== undefined && a.state !== "stopped";
    const down = list.filter((b) =>
      b.wakes.some(
        (w) =>
          w.kind === "event" && w.type === completed && w.subject === a.urn,
      ),
    );
    const held = pending.filter((x) => focus(x.agent) === a);
    return (
      <>
        <div className="line">
          <span className="accent">
            {held.length ? "Approval pending" : status(a, d.asOf)}
          </span>
          {editable && (
            <button
              className="soft"
              onClick={() => push({ panel: "edit", id: a.id })}
            >
              Edit agent
            </button>
          )}
        </div>
        {a.instructions && <p className="body">{a.instructions}</p>}
        {editable && (
          <div className="cluster controls">
            {a.state === "active" ? (
              <>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => push({ panel: "summon", id: a.id })}
                >
                  <Icon name="play" />
                  Run now
                </button>
                <button
                  disabled={busy}
                  className="soft"
                  onClick={() => state(a, "pause")}
                >
                  Pause
                </button>
              </>
            ) : (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  state(a, a.state === "draft" ? "activate" : "resume")
                }
              >
                {a.state === "draft" ? "Activate" : "Resume"}
              </button>
            )}
            <button
              className="soft"
              onClick={() => push({ panel: "stop", id: a.id })}
            >
              Stop
            </button>
          </div>
        )}
        {held.map(decisionRow)}
        {a.asking && (
          <p>
            {a.asking.question} · {date(a.asking.expiresAt, true)}
          </p>
        )}
        {a.pauseReason && <p>Paused by {a.pauseReason}</p>}
        {evalLink(a)}
        <button
          className="row"
          onClick={() => {
            go("telemetry");
            choose(a.id);
          }}
        >
          <span>Telemetry</span>
          <Icon name="next" />
        </button>
        <h3>Triggers</h3>
        {a.wakes.length ? (
          a.wakes.map((w, i) => {
            const parent =
              w.kind === "event"
                ? list.find((x) => x.urn === w.subject)
                : undefined;
            return parent ? (
              <button
                className="row"
                key={i}
                onClick={() => inspect(parent.id)}
              >
                <span>{triggerName(w, list)}</span>
                <Icon name="next" />
              </button>
            ) : (
              <p key={i}>
                {triggerName(w, list)}
                {w.kind === "quiet" ? " · " + w.type : ""}
              </p>
            );
          })
        ) : (
          <p>On demand</p>
        )}
        {a.nextWakeAt && <p>Next · {date(a.nextWakeAt, true)}</p>}
        {down.map((b) => (
          <button key={b.id} className="row" onClick={() => inspect(b.id)}>
            <span>Triggers {b.name} on completion</span>
            <Icon name="next" />
          </button>
        ))}
        {a.state !== "stopped" && (
          <button
            className="link"
            onClick={() => push({ panel: "new", initial: a.urn })}
          >
            Add a follow-up agent
          </button>
        )}
        <h3>Access & limits</h3>
        <dl>
          <dt>Actions</dt>
          <dd>{mode[a.autonomy]}</dd>
          <dt>Spent today</dt>
          <dd>
            {money(moneyToday(a, d))} of {money(a.budget.microsPerDay)}
          </dd>
          <dt>Model</dt>
          <dd>{a.model.model}</dd>
          <dt>Tools</dt>
          <dd>{a.tools.map((t) => titleCase(t)).join(", ") || "None"}</dd>
        </dl>
        {!!a.proposals && (
          <button
            className="row"
            onClick={() => push({ panel: "skill", id: a.id })}
          >
            Review skill proposals ({a.proposals})<Icon name="next" />
          </button>
        )}
        {(!!a.memory || !!a.skills?.length) && (
          <details>
            <summary>Memory & skills</summary>
            <p className="body">{a.memory}</p>
            {a.skills?.map((s) => (
              <p key={s.name}>
                {s.name} · {s.description}
              </p>
            ))}
          </details>
        )}
        <h3>Recent runs</h3>
        {recent.length ? (
          <>
            {recent.slice(0, 4).map(runRow)}
            <button
              className="link"
              onClick={() => {
                go("telemetry");
                choose(a.id);
              }}
            >
              All runs
            </button>
          </>
        ) : (
          <p>No runs yet.</p>
        )}
      </>
    );
  }
  function runDetail(r: Run) {
    const t = r.turn,
      parent = rows.find((x) => x.turn.id === r.parent);
    const children = rows.filter((x) => x.parent === t.id);
    return (
      <>
        <p className="accent">
          {runStatus(r)} · {when(t.startedAt)}
        </p>
        <p className="body">{t.note}</p>
        {checkFor(r).map((x) => (
          <button className="row" key={x.id} onClick={() => inspectEvent(x)}>
            <span>{x.title}</span>
            <Gate result={x} />
            <Icon name="next" />
          </button>
        ))}
        {events
          .filter(
            (x) => x.group === "Events" && x.trace && x.trace === t.traceId,
          )
          .map((x) => (
            <button className="row" key={x.id} onClick={() => inspectEvent(x)}>
              {x.title}
              <small>{x.source}</small>
            </button>
          ))}
        <dl>
          <dt>Execution</dt>
          <dd>{states[t.state]}</dd>
          <dt>Trigger</dt>
          <dd>{titleCase(t.wake)}</dd>
          <dt>Steps</dt>
          <dd>{t.steps}</dd>
          <dt>Tool calls</dt>
          <dd>{t.toolCalls}</dd>
          <dt>Cost</dt>
          <dd>{money(t.micros)}</dd>
        </dl>
        {parent && (
          <>
            <h3>Started by</h3>
            {runRow(parent)}
          </>
        )}
        {r.effects.length > 0 && (
          <>
            <h3>Tool calls</h3>
            {r.effects.map((e) => (
              <div key={e.key} className="row">
                <span>{titleCase(e.tool)}</span>
                <small>{titleCase(e.state)}</small>
              </div>
            ))}
          </>
        )}
        {decisions.filter((x) => relates(x, r)).map(decisionRow)}
        {children.length > 0 && (
          <>
            <h3>Follow-up runs</h3>
            {children.map(runRow)}
          </>
        )}
        <button className="link" onClick={() => inspect(r.agent)}>
          View agent
        </button>
        <details>
          <summary>Run details</summary>
          <dl>
            <dt>Run ID</dt>
            <dd>{t.id}</dd>
            <dt>Trace</dt>
            <dd>{t.traceId}</dd>
            {t.endedAt !== undefined && (
              <>
                <dt>Duration</dt>
                <dd>{((t.endedAt - t.startedAt) / 1000).toFixed(2)} s</dd>
              </>
            )}
          </dl>
        </details>
      </>
    );
  }
  function approval(x: EventRow) {
    const mayApprove = focus(x.agent)?.state === "active";
    const source = rows.find((r) => relates(x, r)),
      next =
        source &&
        rows.find(
          (r) => r.parent === source.turn.id && r.turn.wake === "approval",
        );
    return (
      <>
        <h2>{x.title}</h2>
        <p>
          {focus(x.agent)?.name || x.source} · {x.subject}
        </p>
        <p className="body">{x.reason}</p>
        {!x.approval && x.href && d.manager && !example && (
          <a className="link" href={x.href}>
            Decision details
          </a>
        )}
        {reviewable(x) ? (
          example ? (
            <div className="cluster controls">
              {!mayApprove && (
                <p>The agent must be active to approve this request.</p>
              )}
              {[true, false].map((accept) => (
                <button
                  disabled={accept && !mayApprove}
                  key={String(accept)}
                  className={accept ? "primary" : "soft"}
                  onClick={async () => {
                    try {
                      example!.answer(x.id, accept);
                      await refresh();
                    } catch (e) {
                      fail(issue(e));
                    }
                  }}
                >
                  {accept ? "Approve once" : "Decline"}
                </button>
              ))}
            </div>
          ) : (
            <Vote x={x} />
          )
        ) : (
          <p role="status">{x.group === waiting ? "Expired" : x.state}</p>
        )}
        {next && (
          <>
            <h3>Result</h3>
            {runRow(next)}
            <p>{next.turn.note}</p>
          </>
        )}
        {source && (
          <>
            <h3>Requesting run</h3>
            {runRow(source)}
          </>
        )}
      </>
    );
  }
  function evidence(x: EventRow) {
    const agent = matched(x),
      run = relatedRun(x, rows, list);
    return (
      <>
        <h2>{x.title}</h2>
        <p className="body">{x.reason}</p>
        <dl>
          <dt>Result</dt>
          <dd>
            <Gate result={x} />
          </dd>
          <dt>Source</dt>
          <dd>{x.source}</dd>
          <dt>Reported</dt>
          <dd>{date(x.at, true)}</dd>
          {run && (
            <>
              <dt>Execution</dt>
              <dd>{states[run.turn.state]}</dd>
            </>
          )}
        </dl>
        {run && (
          <button className="row" onClick={() => inspectRun(run)}>
            <span>View trace</span>
            <Icon name="next" />
          </button>
        )}
        {agent && (
          <button className="row" onClick={() => inspect(agent.id)}>
            <span>{agent.name}</span>
            <Icon name="next" />
          </button>
        )}
        {agent && evalLink(agent)}
        {x.trace && (
          <details>
            <summary>Trace ID</summary>
            <p>{x.trace}</p>
          </details>
        )}
        {!example && x.href && (
          <a className="link" href={x.href}>
            Event log
          </a>
        )}
      </>
    );
  }
  return (
    <>
      <a
        className="skip"
        href="#content"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to content
      </a>
      <header>
        <button
          className="brand"
          aria-label="Admetos"
          onClick={() => go("home")}
        >
          <img src={logo} width="25" height="25" alt="" />
          Admetos
        </button>
        <span className="cloud-path">Agent Cloud <span>/</span> {nav[page]}</span>
        <div className="cluster right">
          {example && (
            <button
              className="preview"
              onClick={() => push({ panel: "preview" })}
            >
              {location.pathname.startsWith("/sample/")
                ? "Sample data"
                : "Preview"}
            </button>
          )}
          <Tooltip content="Refresh">
          <button
            className="icon"
            aria-label="Refresh"
            disabled={loading}
            onClick={() => {
              more([]);
              void refresh();
            }}
          >
            {loading ? <Spinner label="Refreshing" /> : <Icon name="refresh" />}
          </button>
          </Tooltip>
          <Tooltip content="Search" shortcut="⌘K">
          <button
            className="icon"
            aria-label="Search"
            onClick={() => {
              search("");
              push({ panel: "search" });
            }}
          >
            <Icon name="search" />
          </button>
          </Tooltip>
          <button
            className="icon"
            aria-label="Account"
            onClick={() => push({ panel: "account" })}
          >
            <Icon name="account" />
          </button>
        </div>
      </header>
      <div className="rail">
        <button className="workspace" onClick={() => push({ panel: "spaces" })}>
          <Avatar name={d.workspace.name} size={24} shape="square" />
          <span>{d.workspace.name}</span>
          <Icon name="down" />
        </button>
        <Navigation
          page={page}
          go={go}
          requests={pending.length}
          open={() => push({ panel: "more" })}
        />
        {!example && <nav className="workspace-links" aria-label="Workspace">
          <span>Workspace</span>
          <a href={"/dashboard/overview?view=directory&org=" + org}><OverviewIcon size={18} />Overview</a>
          <a href={"/dashboard/products?org=" + org}><Grid2x2 size={18} />Products</a>
          <a href={base}><Users size={18} />People and teams</a>
          <a href={"/mcp-keys?org=" + org}><Key size={18} />AI clients</a>
        </nav>}
      </div>
      <main id="content" tabIndex={-1} className={"page " + page}>
        {page !== "home" && (
          <div className="line heading">
            <h1>{page === "access" ? "Access & approvals" : nav[page]}</h1>
            {page === "agents" &&
              active &&
              !!list.length &&
              datasetName === "Hosted agents" &&
              create}
          </div>
        )}
        {selectDataset}
        {page === "home" && (
          <>
            <section className="panorama">
              {!matchMedia("(prefers-reduced-motion: reduce)").matches && <div className="cloud-globe" aria-hidden="true">
                <DotGlobe density={45} arcs={0} speed={12} ocean={false} />
              </div>}
              <div>
                <h1>
                  <button onClick={() => push({ panel: "spaces" })}>
                    {(d.workspace.personal ?? d.workspace.slug === "personal")
                      ? "Personal cloud"
                      : d.workspace.name}
                    <Icon name="down" />
                  </button>
                </h1>
                <div className="summary">
                  {!active && d.workspace.role && (
                    <>
                      <button onClick={() => location.assign(base)}>{titleCase(d.workspace.role)}</button>
                      <button onClick={() => push({ panel: "spaces" })}>
                        {d.spaces.length} {d.spaces.length === 1 ? "workspace" : "workspaces"}
                      </button>
                    </>
                  )}
                  {active && (
                    <button onClick={() => go("agents")}>
                      {list.filter((a) => a.state === "active").length} active{" "}
                      {list.filter((a) => a.state === "active").length === 1
                        ? "agent"
                        : "agents"}
                    </button>
                  )}
                  {d.evaluations && grades.passed + grades.failed > 0 && (
                    <button onClick={() => go("evaluations")}>
                      {d.evaluations.partial
                        ? "Partial results"
                        : rate(grades) + " checks passed"}
                    </button>
                  )}
                  {d.billing && (
                    <button className="desktop" onClick={() => go("usage")}>
                      {money(d.billing.available)} available
                    </button>
                  )}
                </div>
              </div>
            </section>
            {!example && <nav className="quick-actions" aria-label="Quick actions">
              <a href={"/dashboard/products?org=" + org}><Grid2x2 size={17}/>Open products<ArrowUpRight size={15}/></a>
              {d.sources.approvals ? <button onClick={() => go("access")}><Icon name="requests" />Approvals{pending.length > 0 && <Badge count={pending.length} tone="info"/>}</button>
                : <a href={"/dashboard/activity?org=" + org}><Icon name="volume" />Activity<ArrowUpRight size={15}/></a>}
              {active ? <button onClick={() => go("agents")}><Bot size={17}/>Manage agents</button>
                : <a href={"/mcp-keys?org=" + org}><Key size={17}/>Connect AI client<ArrowUpRight size={15}/></a>}
              {d.sources.connections || d.sources.composio
                ? <button onClick={() => go("integrations")}><WorkspacePlug size={17}/>Connections</button>
                : <a href={base}><Users size={17}/>Members<ArrowUpRight size={15}/></a>}
            </nav>}
            <div className="hero">
              {active ? (
                list.length ? (
                  activity()
                ) : (
                  empty
                )
              ) : d.signIns ? (
                <SignIns data={d.signIns} asOf={d.asOf} />
              ) : (
                <section>
                  <h2>Cloud activity</h2>
                  <button className="row" onClick={() => go("agents")}>
                    Registered identities <span>{d.agents.length}</span>
                  </button>
                  {d.installations && (
                    <button className="row" onClick={() => {go("integrations");switchData("Workspace apps")}}>
                      Installed apps <span>{d.installations.length}</span>
                    </button>
                  )}
                  <a className="row" href={base}>Workspace settings <Icon name="next" /></a>
                </section>
              )}
              {d.signIns && !active && !choice && !failed ? (
                <section className="review workspaceSummary">
                  <div className="line"><h2>Personal workspace</h2></div>
                  {d.hasPoggle ? (
                    <a className="row" href={"/dashboard/products/poggle?view=context&org=" + org}>
                      <img width="25" height="21" alt="" src={new URL("poggle.png", root).href} />
                      <span>Poggle Spaces</span>
                      {d.installations && <span className="rvalue">
                        {d.installations.some(a=>a.appId==="poggle") ? "Installed" : "Not installed"}
                      </span>}
                      <Icon name="next" />
                    </a>
                  ) : (
                    <button className="row" onClick={() => {go("integrations"); switchData("Workspace apps")}}>
                      <span>App installations</span>
                      <span className="rvalue">{d.installations?.length ?? "Unavailable"}</span>
                      <Icon name="next" />
                    </button>
                  )}
                  <button className="row" onClick={() => {go("agents"); switchData("Registered identities")}}>
                    <span>Registered agents</span><span className="rvalue">{registered.length}</span><Icon name="next" />
                  </button>
                  {d.sources.activity ? (
                    <button className="row" onClick={() => {go("telemetry"); switchData("Workspace events")}}>
                      <span>Recent events</span><span className="rvalue">{events.length}</span><Icon name="next" />
                    </button>
                  ) : d.audit && (
                    <button className="row" onClick={() => {go("telemetry"); switchData("Audit history")}}>
                      <span>Audit history</span><span className="rvalue">{d.audit.rows.length}{d.audit.partial ? "+" : ""}</span><Icon name="next" />
                    </button>
                  )}
                  {d.sources.history ? (
                    <button className="row" onClick={() => {go("access"); switchData("Decision history")}}>
                      <span>Recent decisions</span><span className="rvalue">{decisions.length}</span><Icon name="next" />
                    </button>
                  ) : !example && <a className="row" href="/account">Account security<Icon name="next" /></a>}
                </section>
              ) : (
              <section className="review">
                <div className="line">
                  <h2>{choice || failed ? "Needs review" : "Approvals"}</h2>
                  {pending.length > 1 && (
                    <button className="quiet" onClick={() => go("access")}>
                      View all
                    </button>
                  )}
                </div>
                {choice && (
                  <button
                    className="task"
                    onClick={() => review(choice)}
                    aria-label={"Review request: " + choice.title}
                  >
                    <div className="cluster">
                      {example && <Logo slug="slack" />}
                      <span>{requester?.name || choice.source}</span>
                    </div>
                    <strong>{choice.title}</strong>
                    <span className="reviewLink">Review request</span>
                  </button>
                )}
                {failed && (
                  <button
                    className="failure"
                    onClick={() => inspectEvent(failed)}
                  >
                    <span className="grow">
                      <span>{source(failed)}</span>
                      <small className="warn">
                        {failed.title === "Verification failed"
                          ? "Verification failed"
                          : failed.title + " failed"}
                      </small>
                    </span>
                    <Icon name="next" />
                  </button>
                )}
                {!d.sources.approvals && (
                  <><p role="status">This workspace has no connection to the approval service.</p>
                  {!example && <a className="row" href={"/dashboard/agents?org=" + org}>Review agent access <Icon name="next"/></a>}</>
                )}
                {!choice && !failed && d.sources.approvals && (
                  <>
                    <p>No pending approvals.</p>
                    {decisions.slice(0, 1).map(decisionRow)}
                    <button className="link" onClick={() => go("access")}>
                      Access & approvals
                    </button>
                  </>
                )}
              </section>
              )}
            </div>
            {!rows.length && !events.length && !!d.audit?.rows.length && (
              <section className="results">
                <div className="line">
                  <h2>Recent activity</h2>
                  <button className="quiet" onClick={() => {go("telemetry");switchData("Audit history")}}>View all</button>
                </div>
                <Ledger label="Recent activity" rows={d.audit.rows.slice(0, 6)} id={x=>x.id}
                  open={x=>push({panel:"audit", id:x.id})} empty="No recent activity."
                  columns={[
                    { title: "Activity", get: x=>x.action },
                    { title: "Result", get: x=>x.outcome },
                    { title: "Time", numeric: true, hide:"small", get: x=>x.at, display: x=>date(x.at,true) },
                  ]} />
              </section>
            )}
            {!!rows.length && (
              <section className="results">
                <div className="line">
                  <h2>{chosen ? date(chosen) : "Latest results"}</h2>
                  <button
                    className="quiet"
                    onClick={() => {
                      go("telemetry");
                      select(chosen);
                    }}
                  >
                    View telemetry
                  </button>
                </div>
                {reports(
                  range.filter((r) => r.turn.state !== "running"),
                  true,
                )}
              </section>
            )}
            {!!events.length && !rows.length && (
              <section>
                <div className="line">
                  <h2>Recent events</h2>
                  <button className="quiet" onClick={() => go("telemetry")}>
                    View all
                  </button>
                </div>
                {events.slice(0, 5).map((x) => (
                  <button
                    key={x.id}
                    className="row"
                    onClick={() => inspectEvent(x)}
                  >
                    {x.title}
                    <small>{x.source}</small>
                  </button>
                ))}
              </section>
            )}
          </>
        )}
        {page === "agents" && (
          <>
            {datasetName === "Across apps" &&
              (d.registry ? (
                <>
                  {d.registry.partial && <p role="status">Partial directory</p>}
                  <Ledger
                    label="Across apps"
                    rows={dir}
                    id={(x) => x.id}
                    open={(x) => push({ panel: "registry", id: x.id })}
                    empty="No published agent records."
                    columns={[
                      { title: "Agent", get: (x) => x.name },
                      {
                        title: "Status",
                        get: (x) =>
                          x.records.some((r) => r.pending)
                            ? "Hold pending"
                            : titleCase(x.status),
                      },
                      {
                        title: "Health",
                        hide: "small",
                        get: (x) => titleCase(x.health),
                      },
                      {
                        title: "Control",
                        hide: "small",
                        get: (x) => titleCase(x.governance),
                      },
                      {
                        title: "Records",
                        numeric: true,
                        hide: "medium",
                        get: (x) => x.records.length,
                      },
                    ]}
                  />
                </>
              ) : (
                <p role="status">Agent registry unavailable.</p>
              ))}
            {datasetName === "Hosted agents" && (
              <>
                {active && !!list.length && (
                  <Ledger
                    label="Hosted agents"
                    id={(a) => a.id}
                    open={(a) => inspect(a.id)}
                    rows={list}
                    columns={[
                      {
                        title: "Agent",
                        get: (a) => a.name,
                        display: (a) => drawAgent(a.id),
                      },
                      {
                        title: "Status",
                        get: (a) =>
                          pending.some((x) => focus(x.agent) === a)
                            ? "Needs approval"
                            : status(a, d.asOf),
                      },
                      {
                        title: "Activity (UTC)",
                        hide: "medium",
                        get: (a) => a.lastActiveAt || "",
                        display: (a) =>
                          a.lastActiveAt
                            ? date(a.lastActiveAt) +
                              " · " +
                              time(Date.parse(a.lastActiveAt))
                            : "No activity",
                      },
                      {
                        title: "Pass rate",
                        hide: "small",
                        get: (a) => {
                          const e = assessment(a);
                          return e && e.passed + e.failed
                            ? e.passed / (e.passed + e.failed)
                            : -1;
                        },
                        display: (a) => {
                          const e = assessment(a);
                          return e
                            ? rate(e)
                            : d.evaluations
                              ? "No checks"
                              : "Unavailable";
                        },
                        numeric: true,
                      },
                      {
                        title: "Spent today",
                        hide: "small",
                        get: (a) => moneyToday(a, d),
                        display: (a) => money(moneyToday(a, d)),
                        numeric: true,
                      },
                    ]}
                  />
                )}
                {active && !list.length && empty}
                {!active && <EmptyState bare icon={<Bot size={24}/>} title={problem}
                  text={d.incomplete ? "Refresh to check the service again." : "Connect an AI client or review the identities already registered to this workspace."}
                  action={d.incomplete ? <button className="primary" onClick={refresh}>Refresh</button> :
                    !example && <a className="primary" href={"/mcp-keys?org=" + org}>Connect an AI client</a>} />}
              </>
            )}
            {datasetName === "Registered identities" && (
              <>
                <Ledger
                  rows={registered}
                  empty="No registered identities."
                  label="Registered identities"
                  id={(x) => x.id}
                  open={(x) => push({ panel: "identity", id: x.id })}
                  columns={[
                    {
                      title: "Name",
                      get: (x) => x.name,
                      display: (x) => drawAgent(x.id),
                    },
                    {
                      title: "Access",
                      get: (x) => (x.revoked ? "Revoked" : "Registered"),
                    },
                    {
                      title: "Tool calls",
                      hide: "small",
                      numeric: true,
                      get: (x) => x.calls ?? "Unavailable",
                    },
                  ]}
                />
              </>
            )}
          </>
        )}
        {page === "telemetry" && (
          <>
            {datasetName === "Audit history" &&
              (d.audit ? (
                <>
                  <Ledger
                    label="Audit history"
                    rows={d.audit.rows}
                    id={(x) => x.id}
                    open={(x) => push({ panel: "audit", id: x.id })}
                    empty="No workspace audit records."
                    columns={[
                      { title: "Activity", get: (x) => x.action },
                      { title: "Result", get: (x) => x.outcome },
                      {
                        title: "Time",
                        hide: "small",
                        numeric: true,
                        get: (x) => x.at,
                        display: (x) => date(x.at, true),
                      },
                    ]}
                  />
                  {d.audit.partial && !example && (
                    <a className="soft" href={base + "/audit"}>
                      Earlier records
                    </a>
                  )}
                </>
              ) : (
                <p>Audit unavailable.</p>
              ))}
            {datasetName === "Execution traces" && (
              <>
                {active && !!list.length && (
                  <>
                    <div className="cluster filters">
                      <select
                        aria-label="Agent"
                        value={who}
                        onChange={(e) => {
                          choose(e.target.value);
                          limit(12);
                        }}
                      >
                        <option value="">All agents</option>
                        {list.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Execution status"
                        value={filter}
                        onChange={(e) => {
                          narrow(e.target.value);
                          limit(12);
                        }}
                      >
                        <option value="">All executions</option>
                        {(
                          [
                            "running",
                            "completed",
                            "failed",
                            "resting",
                            "fenced",
                            "indeterminate",
                          ] as const
                        ).map((k) => (
                          <option key={k} value={k}>
                            {states[k]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="hero">
                      {activity()}
                      <aside className="well">
                        <h2>Execution</h2>
                        <dl>
                          <dt>Runs</dt>
                          <dd>{n(range.length)}</dd>
                          <dt>Failed</dt>
                          <dd>
                            {
                              range.filter((r) => r.turn.state === "failed")
                                .length
                            }
                          </dd>
                          {stats.length > 0 && (
                            <>
                              <dt>Median duration</dt>
                              <dd>{seconds(stats[0])}</dd>
                              <dt>95th percentile</dt>
                              <dd>{seconds(stats[1])}</dd>
                            </>
                          )}
                        </dl>
                        <small>
                          {stats.length
                            ? n(
                                range.filter((r) => elapsed(r) != null).length,
                              ) + " timed runs"
                            : "No durations reported"}
                        </small>
                      </aside>
                    </div>
                    <h2>Traces</h2>
                    {reports(range)}
                    {count < range.length && (
                      <button
                        className="soft"
                        onClick={() => limit(count + 24)}
                      >
                        Show more
                      </button>
                    )}
                  </>
                )}
                {!active && <p>{problem}</p>}
                {active && !list.length && <p>No hosted agents yet.</p>}
              </>
            )}
            {datasetName === "Workspace events" && (
              <>
                {!d.sources.activity ? (
                  <p>Event service unavailable.</p>
                ) : (
                  <Ledger
                    rows={events}
                    id={(x) => x.id}
                    open={inspectEvent}
                    label="Workspace events"
                    empty="No events reported."
                    columns={[
                      { title: "Event", get: (x) => x.title },
                      { title: "Source", get: (x) => x.source },
                      {
                        title: "Time",
                        get: (x) => x.at,
                        display: (x) => date(x.at, true),
                        hide: "small",
                      },
                    ]}
                  />
                )}
              </>
            )}
            {!active &&
              !d.manager &&
              d.items
                .filter((x) => x.group === "Runs")
                .map((x) => (
                  <a key={x.id} className="row" href={x.href}>
                    {x.title}
                    <small>{date(x.at, true)}</small>
                  </a>
                ))}
          </>
        )}
        {page === "evaluations" && (
          <>
            {datasetName === "By agent" &&
              (d.evaluations ? (
                <>
                  <div className="line">
                    <h2>Verification</h2>
                    <small>{d.evaluations.days} days</small>
                  </div>
                  {d.evaluations.partial && (
                    <p role="status">
                      Partial evidence. Counts cover the records returned.
                    </p>
                  )}
                  {!!entries.length && (
                    <div className="stats">
                      <div>
                        <small>Pass rate</small>
                        <strong>{rate(grades)}</strong>
                      </div>
                      <div>
                        <small>Passed</small>
                        <strong>{n(grades.passed)}</strong>
                      </div>
                      <div>
                        <small>Failed</small>
                        <strong>{n(grades.failed)}</strong>
                      </div>
                      <div>
                        <small>Open claims</small>
                        <strong>
                          {n(entries.reduce((s, e) => s + e.claims.open, 0))}
                        </strong>
                      </div>
                    </div>
                  )}
                  <Ledger
                    rows={entries}
                    label="Verification by agent"
                    open={(x) => push({ panel: "assess", id: x.id })}
                    id={(x) => x.id}
                    empty="No evaluations reported."
                    columns={[
                      {
                        title: "Agent",
                        get: (x) =>
                          x.name ||
                          list.find((a) => belongs(x, a))?.name ||
                          x.id,
                        display: (x) =>
                          drawAgent(
                            list.find((a) => belongs(x, a))?.id ||
                              x.agentIds[0] ||
                              x.id,
                            x.name ?? undefined,
                          ),
                      },
                      {
                        title: "Passed",
                        get: (x) => x.passed,
                        numeric: true,
                        hide: "small",
                      },
                      {
                        title: "Failed",
                        get: (x) => x.failed,
                        numeric: true,
                        hide: "small",
                      },
                      {
                        title: "Open claims",
                        get: (x) => x.claims.open,
                        hide: "medium",
                        numeric: true,
                      },
                      {
                        title: "Pass rate",
                        get: (x) =>
                          x.passed + x.failed
                            ? x.passed / (x.passed + x.failed)
                            : -1,
                        display: rate,
                        numeric: true,
                      },
                    ]}
                  />
                </>
              ) : (
                <EmptyState icon={<Icon name="eval" />} title={noEvals}
                  text={d.manager ? "Review execution records and checks reported by your connected products." : "Ask an owner to review agent performance."}
                  action={<button className="soft" onClick={() => go("telemetry")}>View activity</button>} />
              ))}
            {datasetName === "Recent checks" &&
              (!d.sources.activity || !d.manager ? (
                <p role="status">
                  {d.manager
                    ? "Event service unavailable."
                    : "Checks require manager access."}
                </p>
              ) : !checks.length ? (
                <p>No checks reported.</p>
              ) : (
                <>
                  <div className="line">
                    <h2>Recent checks</h2>
                    <select
                      aria-label="Check result"
                      value={filter}
                      onChange={(e) => {
                        narrow(e.target.value);
                        limit(12);
                      }}
                    >
                      <option value="">All results</option>
                      <option>Failed</option>
                      <option>Passed</option>
                    </select>
                  </div>
                  {toChecks(
                    checks.filter((x) => !filter || x.state === filter),
                  )}
                  {count <
                    checks.filter((x) => !filter || x.state === filter)
                      .length && (
                    <button className="soft" onClick={() => limit(count + 24)}>
                      Show more
                    </button>
                  )}
                </>
              ))}
          </>
        )}
        {page === "access" && (
          <>
            {datasetName !== "Tool access" && (
              <Ledger
                label={datasetName}
                rows={
                  datasetName === "Pending approvals"
                    ? pending
                    : d.items.filter((x) => x.group === "Decisions")
                }
                empty={
                  datasetName === "Pending approvals"
                    ? d.sources.approvals
                      ? "No pending approvals."
                      : "Approval queue unavailable."
                    : (d.sources.history ?? d.sources.approvals)
                      ? "No decisions recorded."
                      : "Decision history unavailable."
                }
                id={(x) => x.id}
                open={review}
                columns={[
                  { title: "Action", get: (x) => x.title },
                  {
                    title: "Source",
                    get: (x) => focus(x.agent)?.name || x.source,
                    hide: "small",
                  },
                  {
                    title: "Time",
                    get: (x) => x.at,
                    display: (x) => date(x.at, true),
                    hide: "medium",
                  },
                  {
                    title: "Status",
                    get: (x) =>
                      reviewable(x)
                        ? "Needs approval"
                        : x.group === waiting
                          ? "Expired"
                          : x.state,
                  },
                ]}
              />
            )}
            {datasetName === "Tool access" && d.usage && (
              <>
                <Decisions usage={d.usage} />
                {!!d.usage.agents.length && (
                  <Ledger
                    label="Gateway activity"
                    rows={d.usage.agents}
                    id={(x) => x.agentId}
                    open={(x) => {
                      const a = focus(x.agentId);
                      if (a) inspect(a.id);
                      else push({ panel: "identity", id: x.agentId });
                    }}
                    columns={[
                      {
                        title: "Agent",
                        get: (x) => identityName(x.agentId) ?? x.agentId,
                        display: (x) => drawAgent(x.agentId),
                      },
                      {
                        title: "Tool calls",
                        numeric: true,
                        get: (x) => x.calls,
                      },
                      {
                        title: "Sends",
                        hide: "medium",
                        numeric: true,
                        get: (x) => x.sends,
                      },
                      {
                        title: "Deletes",
                        hide: "medium",
                        numeric: true,
                        get: (x) => x.deletes,
                      },
                      {
                        title: "Days over budget",
                        hide: "small",
                        numeric: true,
                        get: (x) => x.daysOverBudget,
                      },
                    ]}
                  />
                )}
              </>
            )}
            {!example && d.manager && (
              <a href={base + "/autonomy"} className="link">
                Autonomy report
              </a>
            )}
          </>
        )}
        {page === "integrations" && (
          <>
            {datasetName === "Workspace apps" &&
              (d.installations ? (
                <Ledger
                  label="Installed apps"
                  rows={d.installations}
                  id={(x) => x.appId}
                  open={(x) => push({ panel: "grant", id: x.appId })}
                  empty="No active installations."
                  columns={[
                    { title: "App", get: (x) => x.name },
                    {
                      title: "Permissions",
                      numeric: true,
                      get: (x) => x.scopes.length,
                    },
                    {
                      title: "Event filters",
                      hide: "small",
                      numeric: true,
                      get: (x) => x.subscribes?.length ?? "Unknown",
                    },
                  ]}
                />
              ) : (
                <p>Installations unavailable.</p>
              ))}
            {datasetName === "Connections" &&
              (d.sources.composio ? (
                <Integrations
                  create={(initial) => push({ panel: "new", initial })}
                  reload={refresh}
                />
              ) : (
                <EmptyState title="Integration setup unavailable." icon={<WorkspacePlug />}
                  text={d.sources.connections ? "Manage existing connections in your workspace." : "Explore apps for " + d.workspace.name + " and review their permissions."}
                  action={!example && <a className="soft" href={d.sources.connections ? base + "/connections" : "/dashboard/products?org=" + org}>
                    {d.sources.connections ? "Manage connections" : "Explore products"}</a>} />
              ))}
            {!example &&
              datasetName === "Connections" && d.sources.composio &&
              d.sources.connections && (
                <a className="soft" href={base + "/connections"}>
                  Manage account connections
                </a>
              )}
          </>
        )}
        {page === "usage" && (
          <>
            {active && !!list.length && (
              <div className="hero">
                {activity()}
                <aside className="well">
                  <h2>Wallet</h2>
                  {d.billing ? (
                    <>
                      <div>
                        <span className="balance">
                          {money(d.billing.available)}
                        </span>
                        <p>Available</p>
                      </div>
                      <p>
                        {money(d.billing.spent)} spent in {d.billing.days} days
                      </p>
                    </>
                  ) : (
                    <p>Balance unavailable</p>
                  )}
                  {!example && d.billing && (
                    <a className="soft" href={base + "/wallet"}>
                      Billing details
                    </a>
                  )}
                </aside>
              </div>
            )}
            {(!active || !list.length) && d.billing && (
              <div className="row">
                Wallet balance <strong>{money(d.billing.available)}</strong>
                {!example && <a href={base + "/wallet"}>Billing details</a>}
              </div>
            )}
            {active && list.length > 0 && (
              <>
                <h2>{chosen ? date(chosen) : "Spend by agent"}</h2>
                {list.map((a) => {
                  const runs = range.filter((r) => r.agent === a.id);
                  return (
                    <button
                      className="row"
                      key={a.id}
                      onClick={() => inspect(a.id)}
                    >
                      <span>{a.name}</span>
                      <small>{runs.length} runs</small>
                      <strong>
                        {money(runs.reduce((n, x) => n + x.turn.micros, 0))}
                      </strong>
                      <Icon name="next" />
                    </button>
                  );
                })}
              </>
            )}
            {d.billing && d.billing.breakdown.length > 0 && (
              <>
                <h2>Wallet charges</h2>
                <p>{d.billing.days} days</p>
                {d.billing.breakdown.map((x, i) => (
                  <div className="row" key={i}>
                    <span>{x.name}</span>
                    <span>{money(x.micros)}</span>
                  </div>
                ))}
              </>
            )}
            {d.usage && (
              <>
                <h2>Gateway · {d.usage.days} days</h2>
                <dl>
                  <dt>Tool calls</dt>
                  <dd>{d.usage.calls}</dd>
                  <dt>Approval requests</dt>
                  <dd>{d.usage.asked}</dd>
                  <dt>Denied</dt>
                  <dd>{d.usage.denied}</dd>
                </dl>
              </>
            )}
            {!d.usage && !d.billing && <EmptyState icon={<Icon name="usage"/>}
              title="Billing unavailable." text={d.manager ? "Check your workspace access or refresh to try again." : "A workspace owner or admin can review usage and billing."}
              action={!example && <a className="soft" href={base}>View workspace</a>} />}
          </>
        )}
      </main>
      {p === "more" &&
        inspector(
          "More",
          destinations.slice(main.length).map((id) => (
            <button className="row" key={id} onClick={() => go(id)}>
              <Destination id={id} />
              <Icon name="next" />
            </button>
          )),
        )}
      {p === "registry" &&
        federated &&
        inspector(
          federated.name,
          <>
            <dl>
              <dt>Status</dt>
              <dd>{titleCase(federated.status)}</dd>
              <dt>Health</dt>
              <dd>{titleCase(federated.health)}</dd>
              {federated.lastActiveAt && (
                <>
                  <dt>Last active</dt>
                  <dd>{date(federated.lastActiveAt, true)}</dd>
                </>
              )}
              {federated.unresolved > 0 && (
                <>
                  <dt>Unresolved identities</dt>
                  <dd>{federated.unresolved}</dd>
                </>
              )}
            </dl>
            {local && (
              <button className="row" onClick={() => inspect(local.id)}>
                View hosted agent
                <Icon name="next" />
              </button>
            )}
            {grade && (
              <button
                className="row"
                onClick={() => push({ panel: "assess", id: grade.id })}
              >
                View evaluation
                <Icon name="next" />
              </button>
            )}
            <h3>Source records</h3>
            {federated.records.map((r) => (
              <details key={r.urn}>
                <summary>
                  {r.platform} · {r.app}
                </summary>
                <dl>
                  <dt>Reported status</dt>
                  <dd>{titleCase(r.source)}</dd>
                  <dt>Effective status</dt>
                  <dd>{titleCase(r.status)}</dd>
                  <dt>Health</dt>
                  <dd>{titleCase(r.health)}</dd>
                  <dt>Control</dt>
                  <dd>
                    {r.governance === "observed"
                      ? "Observe only"
                      : r.governance === "honoured"
                        ? "Accepts holds"
                        : "Gateway policy"}
                  </dd>
                  {r.pending && (
                    <>
                      <dt>Hold</dt>
                      <dd>Awaiting confirmation</dd>
                    </>
                  )}
                  <dt>Record</dt>
                  <dd>{r.urn}</dd>
                </dl>
              </details>
            ))}
          </>,
        )}
      {p === "grant" &&
        installation &&
        inspector(
          installation.name,
          <>
            <h3>Granted permissions</h3>
            {installation.scopes.length ? (
              installation.scopes.map((k) => (
                <div className="row" key={k}>
                  {k}
                </div>
              ))
            ) : (
              <p>No permissions.</p>
            )}
            <h3>Event filters</h3>
            {installation.subscribes === null ? (
              <p>Not recorded.</p>
            ) : installation.subscribes.length ? (
              installation.subscribes.map((k) => (
                <div className="row" key={k}>
                  {k}
                </div>
              ))
            ) : (
              <p>No filters.</p>
            )}
            {!example && (
              <a href={base} className="soft">
                Manage installations
              </a>
            )}
          </>,
        )}
      {p === "audit" &&
        auditRecord &&
        inspector(
          auditRecord.action,
          <>
            <dl>
              <dt>Workspace</dt>
              <dd>{d.workspace.name}</dd>
              <dt>Result</dt>
              <dd>{auditRecord.outcome}</dd>
              <dt>Recorded</dt>
              <dd>{date(auditRecord.at, true)}</dd>
            </dl>
            {!example && (
              <a href={base + "/audit"} className="soft">
                Full audit history
              </a>
            )}
          </>,
        )}
      {p === "identity" &&
        identity &&
        inspector(
          identity.name,
          <>
            <p>
              {identity.revoked === null
                ? "Reported by the gateway"
                : identity.revoked
                  ? "Access revoked"
                  : "Registered identity"}
            </p>
            <dl>
              <dt>Agent ID</dt>
              <dd>{identity.id}</dd>
              {identity.calls != null && (
                <>
                  <dt>Tool calls</dt>
                  <dd>{identity.calls}</dd>
                </>
              )}
            </dl>
            {!example && (
              <a className="link" href={"/dashboard/agents?org=" + org}>
                Manage identities
              </a>
            )}
          </>,
        )}
      {p === "check" &&
        item &&
        inspector(
          item.group === "Checks" ? "Verification" : "Event",
          evidence(item),
        )}
      {p === "assess" &&
        assessed &&
        inspector(
          assessed.name || "Evaluation",
          <>
            <Verdicts entry={assessed} />
            {list
              .filter((a) => belongs(assessed, a))
              .map((a) => (
                <button
                  key={a.id}
                  className="row"
                  onClick={() => inspect(a.id)}
                >
                  <span>View {a.name}</span>
                  <Icon name="next" />
                </button>
              ))}
            {checks
              .filter(
                (x) =>
                  list.some((a) => belongs(assessed, a) && related(x, a)) ||
                  assessed.urns.includes(x.subject),
              )
              .slice(0, 8)
              .map((x) => (
                <button
                  key={x.id}
                  className="row"
                  onClick={() => inspectEvent(x)}
                >
                  <span className="oneLine" title={x.title}>
                    {x.title}
                  </span>
                  <small>{date(x.at)}</small>
                  <Gate result={x} />
                  <Icon name="next" />
                </button>
              ))}
          </>,
        )}
      {p === "spaces" &&
        inspector(
          "Workspaces",
          d.spaces.map((s) => (
            <a
              className="row"
              key={s.slug}
              href={"?org=" + encodeURIComponent(s.slug)}
            >
              {s.name}
              {s.slug === d.workspace.slug && <Icon name="check" />}
            </a>
          )),
        )}
      {p === "account" &&
        inspector(
          "Account",
          <>
            <button className="row" onClick={() => push({ panel: "spaces" })}>
              Workspace <span>{d.workspace.name}</span>
            </button>
            <button className="row" onClick={() => go("usage")}>
              Usage & billing
              <Icon name="next" />
            </button>
            {d.hasPoggle && (
              <a className="row" href={"/dashboard/products/poggle?view=context&org=" + org}>
                Poggle Spaces <Icon name="next" />
              </a>
            )}
            {example ? (
              <button
                className="row"
                onClick={() => push({ panel: "preview" })}
              >
                Preview settings
                <Icon name="next" />
              </button>
            ) : (
              <>
                <a className="row" href={"/dashboard/overview?view=directory&org=" + org}>Workspace overview <Icon name="next" /></a>
                <a className="row" href={base}>People and teams <Icon name="next" /></a>
                <a className="row" href="/account">Account settings <Icon name="next" /></a>
                <form method="post" action="/logout"><button className="soft">Sign out</button></form>
              </>
            )}
          </>,
        )}
      {p === "preview" &&
        example &&
        inspector(
          "Private preview",
          <>
            <p>Sample data · Changes stay on this device.</p>
            {location.pathname.startsWith("/sample/") && (
              <a className="row" href="/">
                Return to account <Icon name="next" />
              </a>
            )}
            <a className="row" href="./entry.html">
              Replay sign-in
              <Icon name="next" />
            </a>
            <button className="row" onClick={example.reset}>
              Reset {d.workspace.name} sample
            </button>
          </>,
        )}
      {p === "search" &&
        inspector(
          "Search",
          <>
            <input
              data-focus
              aria-label="Search Admetos"
              value={q}
              onChange={(e) => search(e.target.value)}
              placeholder="Search Admetos"
            />
            {destinations
              .filter((id) => nav[id].toLowerCase().includes(q.toLowerCase()))
              .map((id) => (
                <button className="row" key={id} onClick={() => go(id)}>
                  <Destination id={id} />
                  <Icon name="next" />
                </button>
              ))}
            {q &&
              checks
                .filter((x) => x.title.toLowerCase().includes(q.toLowerCase()))
                .slice(0, 3)
                .map((x) => (
                  <button
                    className="row"
                    key={x.id}
                    onClick={() => inspectEvent(x)}
                  >
                    {x.title}
                    <Gate result={x} />
                  </button>
                ))}
            {list
              .filter((a) =>
                (a.name + " " + a.instructions)
                  .toLowerCase()
                  .includes(q.toLowerCase()),
              )
              .map((a) => (
                <button
                  className="row"
                  key={a.id}
                  onClick={() => inspect(a.id)}
                >
                  {a.name}
                  <Icon name="next" />
                </button>
              ))}
            {q &&
              rows
                .filter((r) =>
                  (
                    r.turn.id +
                    " " +
                    r.turn.traceId +
                    " " +
                    r.turn.note +
                    " " +
                    r.effects.map((e) => e.tool).join(" ")
                  )
                    .toLowerCase()
                    .includes(q.toLowerCase()),
                )
                .slice(0, 5)
                .map(runRow)}
          </>,
        )}
      {p === "new" &&
        inspector(
          "New agent",
          <Editor
            busy={busy}
            cloud={d}
            save={command}
            initial={view?.initial}
          />,
        )}
      {a &&
        p === "edit" &&
        inspector(
          "Edit agent",
          <Editor busy={busy} cloud={d} save={command} agent={a} />,
        )}
      {a && p === "agent" && inspector(a.name, agentDetail(a))}
      {a &&
        p === "stop" &&
        inspector(
          "Stop " + a.name + "?",
          <>
            <p>
              Stopping is permanent. Pause instead to keep the option to resume.
            </p>
            <button
              className="primary"
              disabled={busy}
              onClick={() => state(a, "stop")}
            >
              Stop permanently
            </button>
          </>,
        )}
      {a &&
        p === "summon" &&
        inspector(
          "Run " + a.name,
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void command({
                op: "summon",
                id: a.id,
                note: new FormData(e.currentTarget).get("note") || undefined,
              });
            }}
          >
            <label>
              Note for this run (optional)
              <textarea name="note" data-focus maxLength={2000} />
            </label>
            <button className="primary" disabled={busy}>
              {example ? "Run test" : "Start run"}
            </button>
          </form>,
        )}
      {a &&
        p === "skill" &&
        inspector(
          "Skill proposals",
          <Skills a={a} busy={busy} command={command} />,
        )}
      {r && inspector(focus(r.agent)?.name + " run", runDetail(r))}
      {p === "review" &&
        item &&
        inspector(
          item.approval ? "Approval" : "Access decision",
          approval(item),
        )}
    </>
  );
}
function Vote({ x }: { x: EventRow }) {
  const [state, set] = useState("checking");
  useEffect(() => {
    let alive = true;
    request(
      "/company/state?org=" +
        org +
        "&approval=" +
        encodeURIComponent(x.approval!),
    )
      .then((d) => {
        if (alive) set(d.available ? "review" : d.status);
      })
      .catch(() => {
        if (alive) set("Unavailable");
      });
    return () => {
      alive = false;
    };
  }, [x]);
  return state === "review" ? (
    <a
      className="primary"
      href={
        "/l/" +
        encodeURIComponent("urn:admetos:govern:call_approval:" + x.approval)
      }
    >
      Review in Govern
    </a>
  ) : (
    <p>{titleCase(state)}</p>
  );
}
function Skills({
  a,
  busy,
  command,
}: {
  a: Agent;
  busy: boolean;
  command: (c: Record<string, unknown>) => void;
}) {
  type Offer = {
    proposal: { id: string; state: string; expiresAt: string };
    skillMd: string;
    tainted: boolean;
  };
  const [offers, set] = useState<Offer[]>(),
    [err, fail] = useState(false);
  useEffect(() => {
    let current = true;
    agents({ op: "proposals", id: a.id })
      .then((v) => {
        if (current) set((v as { proposals: Offer[] }).proposals);
      })
      .catch(() => {
        if (current) fail(true);
      });
    return () => {
      current = false;
    };
  }, [a]);
  return err ? (
    <p role="alert">Couldn’t load proposals.</p>
  ) : !offers ? (
    <p>Loading…</p>
  ) : (
    <>
      {offers.map((o) => (
        <section key={o.proposal.id}>
          <p className="body">{o.skillMd}</p>
          {o.tainted && <p>Includes external input.</p>}
          {o.proposal.state === "offered" &&
          Date.parse(o.proposal.expiresAt) > Date.now() ? (
            <div className="cluster">
              {(["accept", "dismiss"] as const).map((decision) => (
                <button
                  key={decision}
                  disabled={busy}
                  className="soft"
                  onClick={() =>
                    command({
                      op: "decide",
                      id: a.id,
                      proposal: o.proposal.id,
                      decision,
                    })
                  }
                >
                  {titleCase(decision)}
                </button>
              ))}
            </div>
          ) : (
            <p>{titleCase(o.proposal.state)}</p>
          )}
        </section>
      ))}
    </>
  );
}
createRoot(document.getElementById("company")!).render(<App />);
