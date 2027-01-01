import { ChevronDown, FolderOpen, PanelLeft } from "../../apps/web/.apollo/build/controls";
import { RowAction } from "../../apps/web/src/components/actions";
import { Avatar } from "../../apps/web/.apollo/build/controls";
import { rate } from "./model";
import {
  orbIdentity,
  ORB_PALETTE,
} from "../../apps/web/src/components/orb/palette";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { type Assessment, type EventRow, type Cloud, date } from "./model";
import { Icon } from "./ui";

export const nav = {
  home: "Home",
  agents: "Agents",
  telemetry: "Telemetry",
  evaluations: "Evaluations",
  access: "Access",
  integrations: "Integrations",
  usage: "Usage & billing",
};
export type Page = keyof typeof nav;
const icons = {
  home: "overview",
  agents: "team",
  telemetry: "volume",
  evaluations: "eval",
  access: "choice",
  integrations: "integrations",
  usage: "usage",
} as const;
export const destinations = Object.keys(nav) as Page[];
export const main = destinations.slice(0, 3);
export function Destination({ id }: { id: Page }) {
  return (
    <>
      <Icon name={icons[id]} />
      <span className="navLabel">{nav[id]}</span>
    </>
  );
}
export function Navigation({
  page,
  files,
  go,
  open,
  requests,
}: {
  page: Page;
  files?: string;
  go: (page: Page) => void;
  open: () => void;
  requests: number;
}) {
  return (
    <nav className="navigation" aria-label="Cloud">
      {files && <a className="company-files" href={files}>
        <FolderOpen aria-hidden /><span className="navLabel">Files</span>
      </a>}
      {destinations.map((id) => (
        <RowAction
          key={id}
          className={main.includes(id) ? "" : "secondary"}
          aria-current={id === page ? "page" : undefined}
          onClick={() => go(id)}
        >
          <Destination id={id} />
          {id === "access" && requests > 0 && (
            <span aria-hidden="true" className="badge">
              {requests}
            </span>
          )}
        </RowAction>
      ))}
      <RowAction
        className="more"
        aria-current={!main.includes(page) ? "page" : undefined}
        onClick={open}
      >
        <PanelLeft aria-hidden />
        <span className="navLabel">More</span>
      </RowAction>
    </nav>
  );
}

type Column<T> = {
  title: string;
  get: (v: T) => string | number;
  display?: (v: T) => ReactNode;
  numeric?: boolean;
  hide?: "small" | "medium";
};
// Keep the same columns for all records, including a sorted or paged result.
// The primary column absorbs spare space. Secondary columns have minimum
// readable widths in rem. A narrower surface reveals the rest on inspection.
const cellWidth: Record<string, number> = {
  "Activity (UTC)": 11,
  "Started (UTC)": 11,
  Time: 11,
  "Time (UTC)": 9,
  Result: 9,
  Agent: 13,
  Source: 10,
  Status: 10,
  Execution: 9,
  Access: 9,
  Duration: 7,
  "Days over budget": 10,
  "Open claims": 8,
  "Spent today": 8,
  "Pass rate": 7,
  Check: 6.75,
  Passed: 5,
  Failed: 5,
  Calls: 5,
  Sends: 5,
  Deletes: 6,
  Cost: 6,
};
const alignEnd = new Set([
  "Check",
  "Result",
  "Execution",
  "Status",
  "Access",
  "Source",
  "Time",
  "Activity (UTC)",
  "Started (UTC)",
]);
export function Ledger<T>({
  rows,
  columns,
  id,
  open,
  label,
  empty,
  limit,
}: {
  rows: T[];
  limit?: number;
  columns: Column<T>[];
  id: (v: T) => string;
  open: (v: T) => void;
  label: string;
  empty?: string;
}) {
  const [sort, order] = useState<{ title: string; sign: number }>();
  const ref = useRef<HTMLDivElement>(null);
  const [em, measure] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const fit = () =>
      measure(
        el.clientWidth /
          parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    // A text-size change can leave the ledger's box width unchanged.
    const probe = el.querySelector("span.measureRem");
    if (probe) observer.observe(probe);
    return () => observer.disconnect();
  }, []);
  const candidates = columns.slice(1).map((c, i) => ({
    i,
    width: cellWidth[c.title] ?? 8,
    priority: c.hide === "medium" ? 2 : c.hide === "small" ? 1 : 0,
  }));
  const chosen = new Map<number, number>();
  let room = em - 12;
  for (const { i, width, priority } of candidates.sort(
    (a, b) => a.priority - b.priority,
  )) {
    if (!chosen.size) {
      const widthUsed = Math.min(width, Math.max(6.25, em * 0.46));
      chosen.set(i, widthUsed);
      room -= widthUsed;
    } else if (
      room >= width &&
      (!priority || em >= (priority === 1 ? 33 : 49))
    ) {
      chosen.set(i, width);
      room -= width;
    }
  }
  const visible = columns
    .map((c, i) => ({ c, i, width: chosen.get(i - 1) }))
    .filter((x) => !x.i || x.width !== undefined);
  const col = visible.find((x) => x.c.title === sort?.title)?.c;
  const values =
    sort && col
      ? [...rows].sort((a, b) => {
          const x = col.get(a),
            y = col.get(b);
          return (
            sort.sign *
            (typeof x === "number" && typeof y === "number"
              ? x - y
              : String(x).localeCompare(String(y), undefined, {
                  numeric: true,
                }))
          );
        })
      : rows;
  const css = (c: Column<T>, i: number) =>
    [
      c.numeric || (i === visible.length - 1 && alignEnd.has(c.title))
        ? "number"
        : "",
      c.title.includes("UTC") || c.title === "Time" ? "timestamp" : "",
    ].join(" ");
  const shown = values.slice(0, limit);
  return (
    <div className="ledger" ref={ref}>
      <span className="measureRem" aria-hidden="true" />
      {!rows.length ? (
        <p className="empty">{empty ?? "No matches."}</p>
      ) : (
        <table
          aria-label={label}
          data-compact={visible.length < columns.length}
        >
          <colgroup>
            {visible.map(({ c, width }) => (
              <col
                key={c.title}
                style={width ? { width: width + "rem" } : undefined}
              />
            ))}
          </colgroup>
          <thead>
            <tr>
              {visible.map(({ c }, index) => (
                <th
                  key={c.title}
                  scope="col"
                  className={css(c, index)}
                  aria-sort={
                    col === c
                      ? sort?.sign === 1
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <RowAction
                    onClick={() =>
                      order({
                        title: c.title,
                        sign:
                          sort?.title === c.title
                            ? -sort.sign
                            : c.numeric
                              ? -1
                              : 1,
                      })
                    }
                  >
                    <span>{c.title}</span>
                    {col === c && <ChevronDown aria-hidden />}
                  </RowAction>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((x) => (
              <tr key={id(x)} onClick={() => open(x)}>
                {visible.map(({ c }, index) => {
                  const content = c.display ? c.display(x) : c.get(x);
                  return (
                    <td className={css(c, index)} key={c.title}>
                      {index === 0 ? (
                        <RowAction
                          onClick={(e) => {
                            e.stopPropagation();
                            open(x);
                          }}
                          title={String(c.get(x))}
                        >
                          <span className="cell">{content}</span>
                        </RowAction>
                      ) : (
                        <span className="cell">{content}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export const n = (i: number) => i.toLocaleString("en-US");
export function Gate({ result }: { result: EventRow }) {
  return (
    <span className={result.state === "Failed" ? "warn" : "accent"}>
      {result.state}
    </span>
  );
}
export function Verdicts({ entry: e }: { entry: Assessment }) {
  const c = e.claims.counts;
  return (
    <>
      <p>
        {date(e.window.from)} to {date(e.window.to)}
        {e.truncated ? " · Partial evidence" : ""}
      </p>
      <h3>Verification</h3>
      <dl>
        <dt>Pass rate</dt>
        <dd>{rate(e)}</dd>
        <dt>Passed</dt>
        <dd>{n(e.passed)}</dd>
        <dt>Failed</dt>
        <dd>{n(e.failed)}</dd>
      </dl>
      {e.suites.map((s) => (
        <div className="row" key={s.suite}>
          <span>{s.suite}</span>
          <small>
            {n(s.passed)} of {n(s.failed + s.passed)} passed
          </small>
        </div>
      ))}
      <h3>Agent claims</h3>
      {e.claims.made +
      e.claims.open +
      Object.values(c).reduce((s, x) => s + x, 0) ? (
        <dl>
          <dt>Made</dt>
          <dd>{e.claims.made}</dd>
          <dt>Still open</dt>
          <dd>{e.claims.open}</dd>
          <dt>Met</dt>
          <dd>{c.met}</dd>
          <dt>Missed</dt>
          <dd>{c.missed}</dd>
          <dt>Refuted</dt>
          <dd>{c.refuted}</dd>
          <dt>Couldn’t verify</dt>
          <dd>{c.unevaluable}</dd>
        </dl>
      ) : (
        <p>No claims reported in this period.</p>
      )}
      {e.evidence && (
        <>
          <h3>Evidence</h3>
          <dl>
            <dt>Graded outcomes</dt>
            <dd>{n(e.evidence.graded)}</dd>
            <dt>Fitness</dt>
            <dd>
              {e.evidence.state === "insufficient"
                ? "Insufficient evidence"
                : e.score?.toFixed(3)}
            </dd>
            {e.evidence.lower != null && e.evidence.upper != null && (
              <>
                <dt>95% interval</dt>
                <dd>
                  {(100 * e.evidence.lower).toFixed(1)}% to{" "}
                  {(100 * e.evidence.upper).toFixed(1)}%
                </dd>
              </>
            )}
            {e.evidence.cost != null && (
              <>
                <dt>Cost per met claim or passed check</dt>
                <dd>
                  {(e.evidence.cost / 1e6).toLocaleString("en-US", {
                    maximumFractionDigits: 6,
                  })}{" "}
                  {e.evidence.currency}
                </dd>
              </>
            )}
          </dl>
          {e.evidence.capabilities.map((x) => (
            <details key={x.name}>
              <summary>{x.name}</summary>
              <dl>
                <dt>Graded claims</dt>
                <dd>{n(x.graded)}</dd>
                <dt>Open claims</dt>
                <dd>{n(x.open)}</dd>
                {x.rate != null && (
                  <>
                    <dt>Claims met</dt>
                    <dd>{(100 * x.rate).toFixed(1)}%</dd>
                  </>
                )}
              </dl>
            </details>
          ))}
        </>
      )}
      {!e.evidence && e.score !== null && (
        <details>
          <summary>Fitness score</summary>
          <p>
            {e.score.toFixed(3)} · Lower confidence bound across graded claims
            and checks.
          </p>
        </details>
      )}
    </>
  );
}
export function Decisions({
  usage: u,
}: {
  usage: NonNullable<Cloud["usage"]>;
}) {
  return (
    <>
      <div className="line">
        <h2>Tool access</h2>
        <small>{u.days} days</small>
      </div>
      <div className="stats">
        {Object.entries(u.decisions).map(([k, v]) => (
          <div key={k}>
            <small>
              {
                {
                  allowed: "Allowed",
                  held: "Held",
                  denied: "Denied",
                  unavailable: "Unavailable",
                }[k]
              }
            </small>
            <strong>{n(v)}</strong>
          </div>
        ))}
      </div>
      <details>
        <summary>Approval timing</summary>
        <dl>
          <dt>Answered</dt>
          <dd>{u.approvals.answered}</dd>
          <dt>Expired</dt>
          <dd>{u.approvals.lapsed}</dd>
          {u.approvals.median && (
            <>
              <dt>Median wait</dt>
              <dd>{u.approvals.median}</dd>
            </>
          )}
        </dl>
      </details>
    </>
  );
}

export function AgentName({
  name,
  seed,
  color,
  paused,
}: {
  name: string;
  seed: string;
  color?: string;
  paused?: boolean;
}) {
  const swatch =
    ORB_PALETTE.find((s) => s.name === color) ?? orbIdentity(seed).swatch;
  return (
    <span className="agentName">
      <Avatar aria-hidden kind="agent" seed={seed} color={swatch.a} size={20} shape="square"
        style={{ opacity: paused ? .55 : undefined }} />
      <span>{name}</span>
    </span>
  );
}
