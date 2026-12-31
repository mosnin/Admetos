import { fitnessOf } from "../../packages/contracts/src/fitness";
// Private study only. No credentials, network activity, timers or provider grants.
import {
  type Agent,
  type Run,
  type Cloud,
  type Spec,
  type Example,
  type TriggerChoice,
  type EventRow,
  day,
  nowUTC,
  completed,
  supported,
  newest,
} from "../src/model";
import {
  nextState,
  type ResidentTransition,
} from "../../packages/contracts/src/residents";
const spaces = [
  { name: "Personal", slug: "personal" },
  { name: "Sandbox", slug: "sandbox" },
];
const slug =
  spaces.find((s) => s.slug === new URLSearchParams(location.search).get("org"))
    ?.slug || "personal";
const storage = "admetos.study.03." + slug;
const key = () => crypto.randomUUID().replaceAll("-", "").slice(0, 26);
const defaults = {
  turnsPerDay: 100,
  microsPerDay: 5000000,
  stepsPerTurn: 8,
  toolCallsPerTurn: 6,
};
const agent = (s: Spec): Agent => {
  const id = "res_" + key();
  return {
    ...s,
    id,
    urn: "urn:admetos:agents:resident:" + id,
    agentId: id,
    name: s.name,
    state: "draft",
    version: 1,
    pending: 0,
    running: false,
    health: "unknown",
    usage: {
      day: day(nowUTC()),
      turnsToday: 0,
      microsToday: 0,
      month: nowUTC().slice(0, 7),
      microsMonth: 0,
    },
  };
};
function sample(
  name: string,
  goal: string,
  wakes: Spec["wakes"],
  tools: string[],
  limit = 5,
) {
  const a = agent({
    name,
    instructions: goal,
    wakes,
    tools,
    model: { via: "admetos", model: "openai/gpt-4.1-mini" },
    owner: { kind: "person", sub: "preview" },
    budget: { ...defaults, microsPerDay: limit * 1e6 },
    autonomy: "propose",
  });
  a.state = "active";
  a.health = "ok";
  return a;
}
type Db = {
  evidence: EventRow[];
  agents: Agent[];
  runs: Run[];
  decisions: EventRow[];
  connections: string[];
  subscriptions: { slug: string; id: string; account: string }[];
  created: Record<string, string>;
  shared: string;
};
function record(
  a: Agent,
  at: number,
  wake: string,
  note: string,
  micros: number,
  parent?: string,
): Run {
  const id = key();
  return {
    agent: a.id,
    parent,
    turn: {
      id,
      wake,
      note,
      state: "completed",
      steps: a.tools.length + 2,
      toolCalls: a.tools.length,
      micros,
      startedAt: at,
      endedAt: at + 10400,
      traceId: key(),
    },
    effects: a.tools.map((tool, i) => ({
      key: id + i,
      at: at + 2900 + i * 2700,
      tool,
      state:
        a.autonomy === "propose" && /send|post|write/.test(tool)
          ? "proposed"
          : "done",
    })),
  };
}
function seed(): Db {
  const db: Db = {
    evidence: [],
    agents: [],
    runs: [],
    decisions: [],
    connections: [],
    subscriptions: [],
    created: {},
    shared: "",
  };
  if (slug === "sandbox") return db;
  const scout = sample(
    "Paper scout",
    "Find new papers on long-term memory in autonomous agents. Keep the original sources and remove duplicates.",
    [{ kind: "schedule", cron: "0 */4 * * *" }],
    ["research_search", "research_read"],
    3,
  );
  const editor = sample(
    "Research digest",
    "Summarize the papers from Paper scout. Ask before sharing the digest in #research.",
    [{ kind: "event", type: completed, subject: scout.urn }],
    ["research_read", "connections_slack_send"],
    2,
  );
  editor.autonomy = "act_with_approval";
  db.shared = editor.id;
  const watch = sample(
    "Release monitor",
    "Check the repositories I follow for new releases. Flag breaking changes and link the migration notes.",
    [{ kind: "event", type: "com.admetos.preview.github.new_release" }],
    ["connections_github_releases"],
    4,
  );
  const archive = sample(
    "File organizer",
    "Suggest a folder and tags for each file added to my drive.",
    [{ kind: "event", type: "com.admetos.drive.file.created" }],
    ["drive_read", "drive_write"],
    1,
  );
  const coach = sample(
    "Study partner",
    "Quiz me on the notes I mention. Keep track of the concepts I miss.",
    [{ kind: "mention" }],
    ["drive_read"],
    2,
  );
  db.agents = [scout, editor, watch, archive, coach];
  db.connections = ["slack", "github", "googledrive"];
  db.subscriptions = [{ slug: "new_release", account: "github", id: key() }];
  const now = Date.now(),
    today = Date.parse(day(nowUTC()));
  for (let d = 29; d >= 0; d--) {
    const n = [
      24, 33, 27, 19, 20, 32, 29, 21, 16, 25, 21, 28, 31, 20, 21, 24, 17, 20,
      32, 38, 29, 23, 17, 22, 27, 31, 24, 29, 38, 41,
    ][d];
    const start = today - d * 86400000;
    const span = d ? 86000000 : Math.max(0, now - start - 180000);
    for (let j = 0; j < n; j++) {
      const a =
        j < (d ? 12 : Math.min(10, 2 * Math.floor(span / 14400000)))
          ? db.agents[j % 2]
          : db.agents[2 + (j % 3)];
      const note =
        a === scout
          ? "Collected papers on agent memory"
          : a === editor
            ? "Prepared the research digest"
            : a === watch
              ? "Checked release notes for breaking changes"
              : a === archive
                ? "Suggested a folder for a new file"
                : "Reviewed study notes";
      const r = record(
        a,
        start + Math.floor((span * (j + 1)) / (n + 1)),
        a.wakes[0].kind,
        note,
        10000 + ((j * 31981 + d * 13) % 85000),
        a === editor ? db.runs.at(-1)?.turn.id : undefined,
      );
      if (a === editor) (r.effects.pop(), r.turn.toolCalls--);
      if (a === watch && j === 15 && d % 4 === 1) {
        r.turn.state = "failed";
        r.turn.note = "GitHub timed out";
        r.effects[0].state = "failed";
      }
      db.runs.push(r);
    }
  }
  // Individual checks are independent of execution. User-created previews never
  // inherit a passing check from the seed or from a previous run.
  const missing = record(
    watch,
    now - 259000,
    "event",
    "Flagged a breaking change in the SDK",
    73100,
  );
  db.runs.push(missing);
  coach.state = "paused";
  const parent = record(
    scout,
    now - 142000,
    "schedule",
    "Found 6 new papers on agent memory",
    81600,
  );
  const digest = record(
    editor,
    now - 109000,
    "event",
    "Prepared a six-paper digest",
    54900,
    parent.turn.id,
  );
  db.runs.push(parent, digest);
  const suites = new Map([
    [scout, "Source accuracy"],
    [editor, "Citation coverage"],
    [watch, "Migration links"],
    [archive, "Folder match"],
    [coach, "Answer accuracy"],
  ]);
  for (const [i, r] of db.runs.entries()) {
    const a = db.agents.find((v) => v.id === r.agent)!;
    const t = r.turn;
    t.endedAt = t.startedAt + 6500 + ((i * 3347) % 15900);
    if (t.state !== "completed") continue;
    const failed = r === missing || (i % 41 === 0 && t.startedAt < today);
    const suite = suites.get(a)!;
    db.evidence.push({
      id: "check/" + t.id,
      agent: a.id,
      subject: a.urn,
      trace: t.traceId,
      group: "Checks",
      source: "Verification",
      title: suite,
      state: failed ? "Failed" : "Passed",
      at: new Date(t.endedAt + 500).toISOString(),
      reason:
        r === missing
          ? "The release summary flags a breaking change but omits the link to the migration guide."
          : undefined,
    });
  }
  hold(db, digest);
  return db;
}
function hold(db: Db, r: Run) {
  const id = key();
  r.effects.at(-1)!.state = "proposed";
  db.decisions.unshift({
    id,
    at: new Date(r.turn.endedAt ?? r.turn.startedAt).toISOString(),
    agent: r.agent,
    trace: r.turn.traceId,
    title: "Post the digest to #research?",
    subject: "Slack · #research",
    reason:
      "Memory in autonomous agents\n\nSix new papers cover memory retrieval, shared context and long-running tasks. Two include reproducible benchmarks.",
    group: "Needs a decision",
    state: "Pending",
    approval: id,
    source: "Slack",
    expires: new Date(Date.now() + 86400000).toISOString(),
  });
}
function read(): Db {
  try {
    const s = localStorage.getItem(storage);
    if (s) return JSON.parse(s);
  } catch {}
  return seed();
}
let db = read();
function commit() {
  localStorage.setItem(storage, JSON.stringify(db));
}
function snapshot(): Cloud {
  const asOf = nowUTC();
  const runs = db.runs.sort(newest);
  let spent = 0;
  for (const a of db.agents) {
    const list = runs.filter((r) => r.agent === a.id);
    const own = list.filter(
      (r) => day(new Date(r.turn.startedAt).toISOString()) === day(asOf),
    );
    const total = (rows: Run[]) =>
      rows.reduce((sum, r) => sum + r.turn.micros, 0);
    const sum = total(list);
    spent += sum;
    a.lastActiveAt = list.length
      ? new Date(list[0].turn.startedAt).toISOString()
      : undefined;
    a.usage = {
      day: day(asOf),
      microsToday: total(own),
      turnsToday: own.length,
      month: asOf.slice(0, 7),
      microsMonth: total(
        list.filter(
          (r) =>
            new Date(r.turn.startedAt).toISOString().slice(0, 7) ===
            asOf.slice(0, 7),
        ),
      ),
    };
  }
  const from = new Date(Date.parse(asOf) - 30 * 86400000).toISOString();
  const checks = db.evidence
    .filter((x) => x.at >= from)
    .sort((a, b) => b.at.localeCompare(a.at));
  const entries = db.agents.flatMap((a) => {
    const sample = checks.filter((x) => x.agent === a.id);
    if (!sample.length) return [];
    const claims =
      a.name === "Release monitor"
        ? {
            made: 11,
            open: 2,
            counts: { met: 8, missed: 1, refuted: 0, unevaluable: 0 },
          }
        : a.name === "Paper scout"
          ? {
              made: 19,
              open: 1,
              counts: { met: 16, missed: 0, refuted: 1, unevaluable: 1 },
            }
          : {
              made: 0,
              open: 0,
              counts: { met: 0, missed: 0, refuted: 0, unevaluable: 0 },
            };
    const passed = sample.filter((x) => x.state === "Passed").length,
      failed = sample.length - passed;
    const fitness = fitnessOf(claims.counts, { passed, failed });
    return [
      {
        id: a.urn,
        name: a.name,
        agentIds: [a.id],
        urns: [a.urn],
        passed,
        failed,
        suites: [{ suite: sample[0].title, passed, failed }],
        claims,
        score: fitness.state === "scored" ? fitness.score : null,
        evidence: {
          state: fitness.state,
          graded: fitness.evidence.graded,
          lower: fitness.evidence.lower,
          upper: fitness.evidence.upper,
          cost: null,
          currency: "USD",
          capabilities: [],
        },
        window: { from, to: asOf },
        truncated: false,
      },
    ];
  });
  const calls = runs.reduce((n, r) => n + r.turn.toolCalls, 0);
  const asked = db.decisions.length;
  const top: Cloud = {
    installations: db.agents.length
      ? [
          {
            appId: "pipes",
            name: "Pipes",
            scopes: ["events:read"],
            subscribes: ["com.admetos.pipes.verification.failed"],
          },
        ]
      : [],
    registry: {
      partial: false,
      entries: db.agents
        .filter((a) => a.state === "active" || a.state === "paused")
        .map((a) => {
          const status = a.state,
            health = "unknown",
            governance = "governed";
          return {
            id: a.urn,
            name: a.name,
            status,
            health,
            governance,
            lastActiveAt: a.lastActiveAt ?? null,
            unresolved: 0,
            records: [
              {
                urn: a.urn,
                app: "agents",
                platform: "Admetos",
                source: status,
                status,
                health,
                governance,
                pending: false,
              },
              ...(a.name === "Release monitor"
                ? [
                    {
                      urn: "urn:admetos:pipes:agent:release",
                      app: "pipes",
                      platform: "Pipes",
                      source: "active",
                      status: "active",
                      health: "degraded",
                      governance: "observed",
                      pending: false,
                    },
                  ]
                : []),
            ],
          };
        }),
    },
    audit: {
      partial: false,
      rows: db.decisions.map((x) => ({
        id: x.id,
        at: x.at,
        action: x.title,
        outcome: x.state,
      })),
    },
    evaluations: { days: 30, partial: false, entries },
    usage: {
      days: 30,
      calls,
      changes: runs.filter((r) => r.turn.wake === "approval").length,
      asked,
      denied: 0,
      decisions: {
        allowed: Math.max(0, calls - asked),
        denied: 0,
        held: asked,
        unavailable: 0,
      },
      approvals: {
        answered: db.decisions.filter((x) => x.state !== "Pending").length,
        lapsed: 0,
        median: null,
      },
      agents: db.agents.map((a) => ({
        agentId: a.id,
        calls: runs
          .filter((r) => r.agent === a.id)
          .reduce((n, r) => n + r.turn.toolCalls, 0),
        records: 0,
        sends: runs.filter(
          (r) => r.agent === a.id && r.turn.wake === "approval",
        ).length,
        deletes: 0,
        daysOverBudget: 0,
      })),
    },
    subject: "preview",
    workspace: spaces.find((s) => s.slug === slug)!,
    spaces,
    owner: true,
    manager: true,
    sources: {
      activity: true,
      approvals: true,
      runtime: true,
      connections: true,
      composio: true,
    },
    agents: db.agents.map((a, i) => ({
      id: a.id,
      name: a.name,
      revoked: false,
      color: ["glacier", "iris", "lagoon", "dawn", "mint"][i],
    })),
    items: [...db.decisions, ...checks.slice(0, 50)],
    residents: db.agents,
    asOf,
    runs,
    billing: {
      days: 30,
      spent,
      available: Math.max(0, 100000000 - spent),
      breakdown: spent ? [{ name: "Agent hosting", micros: spent }] : [],
    },
  };
  return structuredClone(top);
}
function start(
  a: Agent,
  reason: string,
  note: string,
  parent?: string,
  visited = new Set<string>(),
) {
  if (visited.has(a.id) || a.state !== "active") return false;
  visited.add(a.id);
  const cost = 34000;
  if (
    a.usage.microsToday + cost > a.budget.microsPerDay ||
    a.usage.turnsToday >= a.budget.turnsPerDay ||
    a.tools.length > a.budget.toolCallsPerTurn ||
    a.tools.length + 2 > a.budget.stepsPerTurn ||
    snapshot().billing!.available < cost
  )
    return false;
  const run = record(a, Date.now(), reason, note, cost, parent);
  run.turn.endedAt = run.turn.startedAt;
  run.effects.forEach((e) => (e.at = run.turn.startedAt));
  db.runs.unshift(run);
  if (
    a.id === db.shared &&
    a.autonomy === "act_with_approval" &&
    a.tools.includes("connections_slack_send")
  )
    hold(db, run);
  for (const next of db.agents)
    if (
      next.wakes.some(
        (w) =>
          w.kind === "event" && w.type === completed && w.subject === a.urn,
      )
    )
      start(
        next,
        "event",
        "Received the result from " + a.name,
        run.turn.id,
        visited,
      );
  return true;
}
const events: Record<string, string[]> = {
  github: ["new_release", "new_issue", "pull_request"],
  slack: ["new_message", "new_mention"],
  gmail: ["new_email"],
  googledrive: ["new_file"],
  linear: ["new_issue"],
};
function types(account: string): TriggerChoice[] {
  return (events[account] || []).map((slug) => ({
    slug,
    name: slug.replaceAll("_", " ").replace(/^./, (x) => x.toUpperCase()),
    fields: [],
  }));
}
const eventType = (a: string, s: string) =>
  "com.admetos.preview." + a + "." + s;
const api: Example = {
  load: () => {
    const current = snapshot();
    commit();
    return current;
  },
  reset: () => {
    localStorage.removeItem(storage);
    location.replace("?org=" + slug);
  },
  answer(id, accept) {
    const item = db.decisions.find((x) => x.id === id),
      r = db.runs.find((x) => x.turn.traceId === item?.trace),
      a = db.agents.find((x) => x.id === item?.agent);
    if (
      !item ||
      item.state !== "Pending" ||
      Date.parse(item.expires!) <= Date.now() ||
      !r ||
      !a ||
      (accept && a.state !== "active")
    )
      throw Error("409");
    item.group = "Decisions";
    item.state = accept ? "Approved" : "Declined";
    if (accept) {
      const receipt = record(
        a,
        Date.now(),
        "approval",
        "Posted the digest to #research",
        0,
        r.turn.id,
      );
      receipt.turn.steps = 1;
      receipt.turn.toolCalls = 1;
      receipt.effects = [
        {
          tool: "connections_slack_send",
          state: "done",
          key: key(),
          at: receipt.turn.startedAt,
        },
      ];
      receipt.turn.endedAt = receipt.turn.startedAt;
      receipt.effects[0].at = receipt.turn.startedAt;
      db.runs.unshift(receipt);
    }
    commit();
  },
  agents: async (c) => {
    if (c.op === "create") {
      const existing = db.agents.find(
        (a) => a.id === db.created[String(c.key)],
      );
      if (existing) return { resident: existing };
      const a = agent(c.spec as Spec);
      db.agents.push(a);
      db.created[String(c.key)] = a.id;
      commit();
      return { resident: a };
    }
    const a = db.agents.find((a) => a.id === c.id);
    if (!a) throw Error("404");
    if (c.version !== undefined && c.version !== a.version) throw Error("409");
    if (c.op === "move") {
      const state = nextState(a.state, c.move as ResidentTransition);
      if (!state) throw Error("409");
      if (state !== "active") {
        for (const item of db.decisions)
          if (item.agent === a.id && item.state === "Pending") {
            item.group = "Decisions";
            item.state = "Cancelled";
          }
      }
      a.state = state;
      a.version++;
    } else if (c.op === "update") {
      for (const item of db.decisions)
        if (item.agent === a.id && item.state === "Pending") {
          item.group = "Decisions";
          item.state = "Cancelled";
        }
      Object.assign(a, c.spec);
      a.version++;
    } else if (c.op === "summon") {
      if (!start(a, "summon", String(c.note || "Manual run")))
        throw Error("limit");
      commit();
      return { queued: true };
    }
    commit();
    return { resident: a };
  },
  triggers: () =>
    db.subscriptions.map((s) => ({
      name:
        supported[s.account] +
        " · " +
        types(s.account).find((x) => x.slug === s.slug)?.name,
      type: eventType(s.account, s.slug),
    })),
  integrations: async (c) => {
    const account = String(c.account);
    if (c.op === "list")
      return {
        accounts: db.connections.map((slug) => ({ id: slug, slug })),
        catalog: Object.entries(supported).map(([slug, name]) => ({
          slug,
          id: slug,
          name,
        })),
      };
    if (c.op === "link" && !db.connections.includes(String(c.config)))
      db.connections.push(String(c.config));
    if (c.op === "triggers")
      return {
        choices: types(account),
        active: db.subscriptions.filter((s) => s.account === account),
      };
    if (
      c.op === "enable" &&
      !db.subscriptions.some((s) => s.slug === c.slug && s.account === account)
    )
      db.subscriptions.push({ slug: String(c.slug), id: key(), account });
    if (c.op === "disable")
      db.subscriptions = db.subscriptions.filter((s) => s.id !== c.instance);
    if (c.op === "test") {
      const s = db.subscriptions.find((x) => x.id === c.instance);
      if (!s) throw Error("404");
      let ran = 0;
      for (const a of db.agents)
        if (
          a.wakes.some(
            (w) =>
              w.kind === "event" && w.type === eventType(s.account, s.slug),
          ) &&
          start(
            a,
            "event",
            "Received " +
              s.slug.replaceAll("_", " ") +
              " from " +
              supported[account],
          )
        )
          ran++;
      if (!ran) throw Error("no-agent");
    }
    commit();
    return {};
  },
};
Object.assign(window, { companyExample: api });
