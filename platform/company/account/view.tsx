import "../src/squircle.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { mount } from "../../access/login/shaders/background.js";
import {
  Navigation,
  Destination,
  nav,
  destinations,
  main,
  Ledger,
  type Page,
} from "../src/overview";
import { Icon, Panel } from "../src/ui";
import { date, day, series, titleCase } from "../src/model";
import { History } from "../src/graph";

type Space = {
  name: string;
  slug: string;
  personal: boolean;
  role: string;
  members: number;
  teams: number;
  keys: number;
  invitations: number;
  created: string;
  agents: number;
  installed: number;
  events: number;
  objects: number;
  links: number;
  consumers: number;
  subscriptions: number;
  deliveries: number;
  dead_letters: number;
  agent_holds: number;
  calls: number | null;
  poggle: number;
  poggleEvents: number;
  setup: boolean;
  outbox: number;
  unsent: number;
  decisions: number;
  gateway: number;
  checks: number;
  activity: [number, string, string][];
  library?: { spaces: number; pages: number; updated: string };
};
type Snapshot = {
  checked: string;
  name: string;
  verified: boolean;
  secondFactor: boolean;
  started: string;
  sessions: number;
  consent: { name: string; updated: string; enabled: boolean }[];
  signins: [number, number][];
  spaces: Space[];
};
type Log = { at: string; title: string; status: string; area: string };
const iso = (ms: number) => new Date(ms).toISOString();
const stamp = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: "UTC",
  });
const getPage = () =>
  Object.hasOwn(nav, location.hash.slice(1))
    ? (location.hash.slice(1) as Page)
    : "home";
const sample = "/sample/";
function Field() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => mount(ref.current!), []);
  return (
    <div className="aurora">
      <canvas ref={ref} className="field" aria-hidden="true" />
    </div>
  );
}
function Poggle() {
  return (
    <img className="mark" src="/poggle.png" alt="" width="25" height="21" />
  );
}
function Row({
  name,
  value,
  action,
  mark,
}: {
  name: string;
  value?: string | number;
  action?: () => void;
  mark?: ReactNode;
}) {
  const content = (
    <>
      {mark}
      <span>{name}</span>
      {value !== undefined && <span className="rvalue">{value}</span>}
    </>
  );
  return action ? (
    <button className="row" onClick={action}>
      {content}
      <Icon name="next" />
    </button>
  ) : (
    <div className="row">{content}</div>
  );
}
function Count({ name, n }: { name: string; n: number }) {
  return (
    <div>
      <small>{name}</small>
      <strong>{n}</strong>
    </div>
  );
}
function InspectLink({ name, url }: { name: string; url: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" className="row">
      <span>{name}</span>
      <Icon name="next" />
    </a>
  );
}
const docs = "https://admetos.si";
function Dashboard({ data: d }: { data: Snapshot }) {
  const [page, setPage] = useState<Page>(getPage),
    [sheet, show] = useState(""),
    [chosen, select] = useState(""),
    [record, inspect] = useState<Log>(),
    [query, search] = useState("");
  const requested = new URLSearchParams(location.search).get("workspace");
  const w =
    (requested ? d.spaces[Number(requested) - 1] : undefined) ??
    d.spaces.find((s) => s.personal) ??
    d.spaces[0];
  const [all, setAll] = useState(false);
  const [outcome, restrict] = useState("");
  const [mode, change] = useState("Sign-ins");
  const [scope, filter] = useState(w.personal ? "Account" : "Workspace");
  const org = docs + "/orgs/" + encodeURIComponent(w.slug);
  const go = (id: Page) => {
    show("");
    select("");
    setAll(false);
    restrict("");
    setPage(id);
    filter(w.personal ? "Account" : "Workspace");
    if (location.hash !== "#" + id)
      window.history.pushState(null, "", "#" + id);
    window.scrollTo(0, 0);
    document.querySelector("main.page")?.scrollTo(0, 0);
  };
  useEffect(() => {
    const pop = () => {
      show("");
      setAll(false);
      restrict("");
      select("");
      setPage(getPage());
      filter(w.personal ? "Account" : "Workspace");
    };
    const find = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        search("");
        show("search");
      }
    };
    addEventListener("popstate", pop);
    addEventListener("keydown", find);
    return () => {
      removeEventListener("popstate", pop);
      removeEventListener("keydown", find);
    };
  }, []);
  const auth: Log[] = d.signins.map(([at, ok]) => ({
    at: iso(at),
    title: "Sign-in",
    status: ok ? "Successful" : "Failed",
    area: "Account",
  }));
  const consent: Log[] = d.consent.map((c) => ({
    title: c.name,
    status: c.enabled ? "Authorized" : "Disabled",
    at: c.updated,
    area: "App access",
  }));
  const account = [
    ...auth,
    ...consent,
    {
      at: d.started,
      title: "Account created",
      status: "Completed",
      area: "Account",
    },
  ].sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
  const workspace: Log[] = w.activity.map(([at, name, result]) => ({
    at: iso(at),
    title:
      name === "organization.created"
        ? "Workspace created"
        : titleCase(name.replaceAll(".", " ")),
    status: titleCase(result),
    area: w.name,
  }));
  if (!workspace.length)
    workspace.push({
      title: "Workspace created",
      at: w.created,
      status: "Created",
      area: w.name,
    });
  const current = scope === "Account" ? account : workspace;
  const success = auth.filter((x) => x.status === "Successful");
  const points = series(
    mode === "Sign-ins" ? success : auth.filter((x) => x.status === "Failed"),
    d.checked,
    7,
  );
  const picked = points.find((x) => x.key === chosen);
  const selected = chosen
    ? auth.filter(
        (x) =>
          day(x.at) === chosen &&
          x.status === (mode === "Sign-ins" ? "Successful" : "Failed"),
      )
    : current;
  const history = selected.filter((x) => !outcome || outcome === x.status);
  const results = Array.from(new Set(selected.map((x) => x.status)));
  const consented = d.consent.find((c) => c.name === "Poggle Spaces")?.enabled;
  const chart = (
    <section className="activity">
      <div className="line">
        <select
          aria-label="Account activity"
          className="plain"
          value={mode}
          onChange={(e) => {
            change(e.target.value);
            restrict("");
            select("");
          }}
        >
          <option>Sign-ins</option>
          <option>Failed attempts</option>
        </select>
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
          restrict("");
          setAll(false);
        }}
        compare={false}
      />
    </section>
  );
  const delivery = (
    <>
      <Row
        name="Events received"
        value={w.events}
        action={() => show("events")}
      />
      <Row name="Subscriptions" value={w.subscriptions} />
      <Row name="Consumers" value={w.consumers} />
      <Row name="Deliveries" value={w.deliveries} />
      <Row name="Dead letters" value={w.dead_letters} />
      <h3>Accounts publisher</h3>
      <Row name="Outbox records" value={w.outbox} />
      <Row name="Waiting to send" value={w.unsent} />
    </>
  );
  const graph = (
    <>
      <Row name="Objects" value={w.objects} />
      <Row name="Relationships" value={w.links} />
      <Row
        name="Agent holds"
        value={w.agent_holds}
        action={() => go("agents")}
      />
      <Row
        name="Verification events"
        value={w.checks}
        action={() => go("evaluations")}
      />
      <InspectLink name="Workspace activity" url={org + "/activity"} />
    </>
  );
  const groups = (
    <section className="review">
      <div className="line">
        <h2>{w.personal ? "Personal workspace" : "Workspace"}</h2>
      </div>
      {w.library ? (
        <Row
          name="Poggle Spaces"
          mark={<Poggle />}
          value={w.poggle ? "Installed" : "Not installed"}
          action={() => show("apps")}
        />
      ) : (
        <Row
          name="App installations"
          value={w.installed}
          action={() => go("integrations")}
        />
      )}
      <Row
        name="Registered agents"
        value={w.agents}
        action={() => go("agents")}
      />
      <Row
        name="Workspace events"
        value={w.events}
        action={() => show("events")}
      />
      <Row
        name="Gateway decisions"
        value={w.decisions}
        action={() => go("access")}
      />
    </section>
  );
  const log = (
    <section className="results">
      <div className="line">
        <h2>
          {chosen
            ? date(chosen)
            : scope === "Account"
              ? "Account activity"
              : "Workspace history"}
        </h2>
        {page === "telemetry" && results.length > 1 && (
          <select
            aria-label="Activity result"
            value={outcome}
            onChange={(e) => {
              restrict(e.target.value);
              setAll(false);
            }}
          >
            <option value="">All results</option>
            {results.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        )}
        {page === "home" && (
          <button
            className="quiet"
            onClick={() => {
              go("telemetry");
              select(chosen);
            }}
          >
            View all
          </button>
        )}
      </div>
      <Ledger
        label="Activity log"
        rows={history}
        limit={page === "home" ? 5 : all ? history.length : 10}
        id={(x) => x.at + x.title}
        open={(x) => {
          inspect(x);
          show("record");
        }}
        empty="No matching activity on this day."
        columns={[
          {
            title: "Activity",
            get: (x) => x.title,
            display: (x) => (
              <>
                {x.title}
                {x.status === "Failed" && (
                  <span className="failed"> failed</span>
                )}
              </>
            ),
          },
          { title: "Result", get: (x) => x.status, hide: "small" },
          {
            title: "Time (UTC)",
            numeric: true,
            get: (x) => Date.parse(x.at),
            display: (x) => (
              <time title={stamp(x.at)} dateTime={x.at}>
                {date(x.at)} · {x.at.slice(11, 16)}
              </time>
            ),
          },
        ]}
      />
      {page === "telemetry" && !all && history.length > 10 && (
        <button className="soft" onClick={() => setAll(true)}>
          Show more
        </button>
      )}
    </section>
  );
  const spaces = (
    <>
      {d.spaces.map((s) => (
        <a
          className="row"
          key={s.slug}
          href={"/?workspace=" + String(d.spaces.indexOf(s) + 1) + "#" + page}
        >
          <span>{s.name}</span>
          {s === w ? <Icon name="check" /> : <Icon name="next" />}
        </a>
      ))}
    </>
  );
  const counts = (
    <div className="stats">
      <Count name="Registered agents" n={w.agents} />
      <Count name="Events" n={w.events} />
      <Count name="Gateway decisions" n={w.decisions} />
      <Count name="Checks" n={w.checks} />
    </div>
  );
  const accountLink = (
    <a
      className="row"
      href={docs + "/dashboard?view=directory"}
      target="_blank"
      rel="noreferrer"
    >
      Admetos account
      <Icon name="next" />
    </a>
  );
  const spaceLink = (
    <a className="row" href={org} target="_blank" rel="noreferrer">
      Manage workspace
      <Icon name="next" />
    </a>
  );
  const info = (
    <>
      <Row name="Your role" value={titleCase(w.role)} />
      <Row name="Created" value={date(w.created)} />
      <Row name="Members" value={w.members} />
      <Row name="Teams" value={w.teams} />
      <Row name="Invitations" value={w.invitations} />
      <Row
        name="App installations"
        value={w.installed}
        action={() => go("integrations")}
      />
      <Row
        name="Setup"
        value={w.setup ? "Complete" : "No completion recorded"}
      />
      {spaceLink}
    </>
  );
  const grant = (
    <>
      {d.consent.map((c) => (
        <div key={c.name}>
          <Row
            name={c.name === "Poggle Spaces" ? "Poggle sign-in" : c.name}
            mark={c.name === "Poggle Spaces" ? <Poggle /> : undefined}
            value={c.enabled ? "Authorized" : "Disabled"}
          />
          <Row name="Last consent" value={stamp(c.updated)} />
        </div>
      ))}
      {consented !== undefined && (
        <>
          <h3>{w.name}</h3>
          <Row
            name="Poggle Spaces"
            value={w.poggle ? "Installed" : "Not installed"}
          />
          <Row
            name="Events from Poggle"
            value={w.poggleEvents}
            action={() => show("events")}
          />
          <InspectLink name="Manage installations" url={org} />
        </>
      )}
      {w.library && (
        <>
          <h3>Poggle library snapshot</h3>
          <Row name="Spaces" value={w.library.spaces} />
          <Row name="Pages" value={w.library.pages} />
          <Row name="Updated" value={stamp(w.library.updated)} />
          <InspectLink
            name="View library"
            url={
              docs +
              "/dashboard/products/poggle?view=context&org=" +
              encodeURIComponent(w.slug)
            }
          />
        </>
      )}
    </>
  );
  const openSample = (
    <a href={sample + "#" + page} className="soft">
      Explore sample data
      <Icon name="next" />
    </a>
  );
  const panel = (title: string, body: ReactNode) => (
    <Panel key={sheet} title={title} close={() => show("")}>
      {body}
    </Panel>
  );
  const lookup = destinations.filter((k) =>
    nav[k].toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <>
      <header>
        <button
          className="brand"
          aria-label="Admetos"
          onClick={() => go("home")}
        >
          <img src="admetos.png" width="25" height="25" alt="" />
          Admetos
        </button>
        <div className="cluster right">
          <button className="preview" onClick={() => show("snapshot")}>
            Snapshot
          </button>
          <button
            className="icon"
            aria-label="Search"
            onClick={() => {
              search("");
              show("search");
            }}
          >
            <Icon name="search" />
          </button>
          <button
            className="icon"
            aria-label="Account"
            onClick={() => show("account")}
          >
            <Icon name="account" />
          </button>
        </div>
      </header>
      <div className="rail">
        <button className="workspace" onClick={() => show("spaces")}>
          <span>{w.name}</span>
          <Icon name="down" />
        </button>
        <Navigation
          page={page}
          go={go}
          requests={0}
          open={() => show("more")}
        />
      </div>
      <main className={"page snapshot " + page}>
        {page !== "home" && (
          <div className="line heading">
            <h1>{nav[page]}</h1>
            <button className="quiet" onClick={() => show("spaces")}>
              {w.name}
              <Icon name="down" />
            </button>
          </div>
        )}
        {page === "home" && (
          <>
            <section className="panorama">
              <Field />
              <div>
                <h1>
                  <button onClick={() => show("spaces")}>
                    {w.personal ? "Personal cloud" : w.name}
                    <Icon name="down" />
                  </button>
                </h1>
                <div className="summary">
                  <button onClick={() => show("workspace")}>
                    {titleCase(w.role)}
                  </button>
                  <button onClick={() => show("spaces")}>
                    {d.spaces.length} workspaces
                  </button>
                  <button onClick={() => show("snapshot")}>
                    {date(d.checked)} snapshot
                  </button>
                </div>
              </div>
            </section>
            <div className="hero">
              {w.personal ? (
                chart
              ) : (
                <section>
                  <h2>Cloud activity</h2>
                  {counts}
                </section>
              )}
              {groups}
            </div>
            {log}
          </>
        )}
        {page === "agents" && (
          <>
            <h2>Registered identities</h2>
            <p>
              {w.agents} registered in {w.name}.
            </p>
            <Row
              name="Workspace"
              value={w.name}
              action={() => show("workspace")}
            />
            <Row
              name="Installed apps"
              value={w.installed}
              action={() => go("integrations")}
            />
            <Row
              name="Hosted agent status"
              value="Unavailable"
              action={() => show("sources")}
            />
            <Row
              name="Holds"
              value={w.agent_holds}
              action={() => show("events")}
            />
            <InspectLink
              name="Manage agents"
              url={docs + "/dashboard/agents?org=" + encodeURIComponent(w.slug)}
            />
          </>
        )}
        {page === "telemetry" && (
          <>
            <div className="cluster filters">
              <select
                aria-label="Activity scope"
                value={scope}
                onChange={(e) => {
                  filter(e.target.value);
                  select("");
                  setAll(false);
                  restrict("");
                }}
              >
                <option>Account</option>
                <option>Workspace</option>
                <option>Event delivery</option>
                <option>Objects and links</option>
              </select>
            </div>
            {scope === "Event delivery" ? (
              delivery
            ) : scope === "Objects and links" ? (
              graph
            ) : scope === "Account" ? (
              <div className="hero">
                {chart}
                <section className="review">
                  <h2>Authentication</h2>
                  <Row name="Successful" value={success.length} />
                  <Row name="Failed" value={auth.length - success.length} />
                  <Row
                    name="Sessions"
                    value={d.sessions}
                    action={() => show("sessions")}
                  />
                </section>
              </div>
            ) : (
              <>
                {counts}
                <Row
                  name="Execution traces"
                  value="Unavailable"
                  action={() => show("sources")}
                />
              </>
            )}
            {(scope === "Account" || scope === "Workspace") && log}
          </>
        )}
        {page === "evaluations" && (
          <>
            <h2>Verification</h2>
            <p>{w.name}</p>
            <Row name="Recorded checks" value={w.checks} />
            <Row
              name="Evaluation scores"
              value="Unavailable"
              action={() => show("sources")}
            />
            <Row name="Evidence sources" action={() => show("events")} />
          </>
        )}
        {page === "access" && (
          <>
            <h2>Workspace</h2>
            {info}
            <h2>Gateway</h2>
            <Row name="Your active access keys" value={w.keys} />
            <Row name="Recorded decisions" value={w.decisions} />
            <Row name="Daily usage records" value={w.gateway} />
            <InspectLink name="Review approvals" url={org + "/approvals"} />
            <InspectLink name="Autonomy and limits" url={org + "/autonomy"} />
            <InspectLink name="Audit history" url={org + "/audit"} />
            <h2>Account</h2>
            <Row
              name="Sessions"
              value={d.sessions}
              action={() => show("sessions")}
            />
            <Row
              name="Two-step verification"
              value={d.secondFactor ? "On" : "Off"}
              action={() => show("account")}
            />
            {accountLink}
          </>
        )}
        {page === "integrations" && (
          <>
            <h2>Account authorizations</h2>
            {grant}
            <h2>Workspace</h2>
            <Row name="Active installations" value={w.installed} />
            <Row
              name="Provider connections"
              value="Unavailable"
              action={() => show("sources")}
            />
            <InspectLink name="Manage connections" url={org + "/connections"} />
          </>
        )}
        {page === "usage" && (
          <>
            <h2>Workspace usage</h2>
            <Row name="Metered calls" value={w.calls ?? "No records"} />
            <Row name="Daily gateway records" value={w.gateway} />
            <Row name="Gateway decisions" value={w.decisions} />
            <Row
              name="Wallet and charges"
              value="Unavailable"
              action={() => show("sources")}
            />
            <InspectLink name="View wallet" url={org + "/wallet"} />
          </>
        )}
      </main>
      {sheet === "events" &&
        panel(
          "Workspace events",
          <>
            <Row name="Events received" value={w.events} />
            <Row
              name="Event delivery"
              action={() => {
                go("telemetry");
                filter("Event delivery");
              }}
            />
            <Row
              name="Objects and links"
              action={() => {
                go("telemetry");
                filter("Objects and links");
              }}
            />
            <Row
              name="Workspace history"
              action={() => {
                go("telemetry");
                filter("Workspace");
              }}
            />
            <Row
              name="App installations"
              value={w.installed}
              action={() => go("integrations")}
            />
          </>,
        )}
      {sheet === "spaces" && panel("Workspaces", spaces)}
      {sheet === "workspace" && panel(w.name, info)}
      {sheet === "sessions" &&
        panel(
          "Sessions",
          <>
            <Row name="Unexpired sessions" value={d.sessions} />
            <p>A device can have more than one session.</p>
            <Row
              name="Last successful sign-in"
              value={success.length ? stamp(success[0].at) : "Unavailable"}
            />
            {accountLink}
          </>,
        )}
      {sheet === "apps" && panel("App access", grant)}
      {sheet === "account" &&
        panel(
          d.name || "Account",
          <>
            <Row
              name="Workspace"
              value={w.name}
              action={() => show("spaces")}
            />
            <Row name="Email" value={d.verified ? "Verified" : "Unverified"} />
            <Row
              name="Two-step verification"
              value={d.secondFactor ? "On" : "Off"}
            />
            <Row
              name="Sessions"
              value={d.sessions}
              action={() => show("sessions")}
            />
            <Row
              name="App authorizations"
              value={d.consent.length}
              action={() => show("apps")}
            />
            {accountLink}
            <Row name="Snapshot details" action={() => show("snapshot")} />
          </>,
        )}
      {sheet === "record" &&
        record &&
        panel(
          record.title,
          <>
            <Row name="Result" value={record.status} />
            <Row name="Scope" value={record.area} />
            <Row name="Recorded" value={stamp(record.at)} />
            {record.area === "App access" && (
              <Row name="Authorization" action={() => show("apps")} />
            )}
          </>,
        )}
      {sheet === "snapshot" &&
        panel(
          "Account snapshot",
          <>
            <p>Read-only · {stamp(d.checked)}</p>
            <Row
              name="Workspaces"
              value={d.spaces.length}
              action={() => show("spaces")}
            />
            <Row name="Data sources" action={() => show("sources")} />
            {openSample}
          </>,
        )}
      {sheet === "sources" &&
        panel(
          "Data sources",
          <>
            <p>Read-only snapshot taken {stamp(d.checked)}.</p>
            <Row name="Accounts" value="Recorded" />
            <Row name="Workspace events" value={w.events} />
            <Row name="Gateway decisions" value={w.decisions} />
            <p>
              Hosted execution, evaluation scores, provider connections and
              wallet balances aren’t available in this snapshot.
            </p>
          </>,
        )}
      {sheet === "more" &&
        panel(
          "More",
          <>
            {destinations.slice(main.length).map((k) => (
              <button key={k} className="row" onClick={() => go(k)}>
                <Destination id={k} />
                <Icon name="next" />
              </button>
            ))}
            <Row name="Switch workspace" action={() => show("spaces")} />
          </>,
        )}
      {sheet === "search" &&
        panel(
          "Search",
          <>
            <input
              aria-label="Search"
              data-focus
              placeholder="Search Admetos"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {["Event delivery", "Objects and links", "Workspace history"]
              .filter((k) => k.toLowerCase().includes(query.toLowerCase()))
              .map((k) => (
                <Row
                  key={k}
                  name={k}
                  action={() => {
                    go("telemetry");
                    filter(k === "Workspace history" ? "Workspace" : k);
                  }}
                />
              ))}
            {lookup.map((k) => (
              <button className="row" key={k} onClick={() => go(k)}>
                <Destination id={k} />
                <Icon name="next" />
              </button>
            ))}
            {d.spaces
              .filter((x) => x.name.toLowerCase().includes(query.toLowerCase()))
              .map((x) => (
                <a
                  className="row"
                  href={"/?workspace=" + String(d.spaces.indexOf(x) + 1)}
                  key={x.slug}
                >
                  {x.name}
                  <Icon name="next" />
                </a>
              ))}
          </>,
        )}
    </>
  );
}
function Account() {
  const [snapshot, set] = useState<Snapshot>();
  const [error, fail] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const res = await fetch("/api/account", {
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        });
        if (!res.ok) throw Error();
        const value = (await res.json()) as Snapshot;
        if (!value.spaces?.length) throw Error();
        if (active) {
          set(value);
          fail(false);
        }
      } catch {
        if (active) {
          set(undefined);
          fail(true);
        }
      }
    };
    const hide = () => set(undefined);
    const restore = (ev: PageTransitionEvent) => {
      if (ev.persisted) void refresh();
    };
    void refresh();
    addEventListener("pagehide", hide);
    addEventListener("pageshow", restore);
    return () => {
      active = false;
      controller.abort();
      removeEventListener("pagehide", hide);
      removeEventListener("pageshow", restore);
    };
  }, []);
  if (snapshot) return <Dashboard data={snapshot} />;
  return (
    <main className="center">
      <h2>{error ? "Account snapshot unavailable" : "Opening Admetos…"}</h2>
      {error && (
        <>
          <a className="soft" href="/">
            Try again
          </a>
          <a className="soft" href={sample}>
            Explore sample data
          </a>
        </>
      )}
    </main>
  );
}
createRoot(document.getElementById("company")!).render(<Account />);
