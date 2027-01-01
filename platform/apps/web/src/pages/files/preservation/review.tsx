import { useEffect, useState, useEffectEvent } from "react";
import type { HoldCase, HoldEvents, HoldExport, HoldResults, HeldVersion } from "@admetos/contracts";
import { Button, CheckField, Input, Select } from "../../../components/ui";
import { useClient } from "../../../lib/data";
import { displayBytes } from "../formats";
import { Pages, stamp, useCases } from "./tools";
const actions: Record<string, string> = {
  opened: "Started hold",
  added: "Added files",
  granted: "Updated permissions",
  revoked: "Revoked permissions",
  extend: "Extended hold",
  request: "Requested release",
  release: "Released hold",
  expired: "Hold expired",
  keep: "Withdrew release request",
  searched: "Searched versions",
  audited: "Opened activity",
  prepared: "Prepared export",
  exported: "Requested download",
  read: "Opened original",
};
function format(k: string, v: string | number | null, name: (id: string) => string) {
  if (k === "until") return stamp(new Date(Number(v)).toISOString());
  if (k === "bytes") return displayBytes(Number(v));
  if (["review", "download", "audit", "text"].includes(k)) return v === 1 ? "Yes" : "No";
  if (k === "user") return name(String(v));
  return String(v);
}
export function CasesLog({ hold }: { hold: HoldCase }) {
  const { actor, run, name } = useCases(),
    client = useClient();
  const [log, set] = useState<HoldEvents>(),
    [skip, page] = useState(0);
  const load = (n: number) =>
    run(async () => {
      set(await client.files({ op: "caseAudit", hold: hold.id, actor, skip: n }));
      page(n);
    });
  const loadInitial = useEffectEvent(load);
  useEffect(() => {
    loadInitial(0);
  }, []);
  return (
    <>
      <h3>Case activity</h3>
      <p>
        Search terms and file contents stay out of the log. A read records when the service opened an original for export. It cannot confirm a
        download finished.
      </p>
      {log && (
        <>
          <div className="files-case-scroll" tabIndex={0} aria-label="Case events">
            {log.rows.map((r) => (
              <details key={r.id}>
                <summary>
                  {actions[r.action] ?? r.action} · {name(r.actor)}
                  <small>{stamp(r.at)}</small>
                </summary>
                <dl>
                  <dt>Event</dt>
                  <dd>{r.id}</dd>
                </dl>
                {Object.entries(r.facts).map(([k, v]) => (
                  <dl key={k}>
                    <dt>{k.charAt(0).toUpperCase() + k.slice(1)}</dt>
                    <dd>{format(k, v, name)}</dd>
                  </dl>
                ))}
              </details>
            ))}
          </div>
          <Pages skip={skip} more={log.more} limit={50} go={load} />
        </>
      )}
    </>
  );
}
type Query = { query: string; body: boolean; by: string; from: string; through: string };
const all: Query = { query: "", body: false, by: "", from: "", through: "" };
const empty = () => new Map<string, HeldVersion>();
export function Evidence({ hold }: { hold: HoldCase }) {
  const { people, actor, run, busy, name } = useCases(),
    client = useClient();
  const [q, set] = useState(all),
    [applied, apply] = useState(all),
    [found, show] = useState<HoldResults>(),
    [skip, page] = useState(0);
  const [items, select] = useState(empty),
    [plan, prepare] = useState<HoldExport>(),
    [confirm, check] = useState(false);
  const load = (n: number, criteria: Query) =>
    run(async () => {
      show(undefined);
      prepare(undefined);
      check(false);
      const { query, body, by, from, through } = criteria;
      const result = await client.files({
        op: "caseFind",
        actor,
        hold: hold.id,
        query,
        body,
        ...(by ? { by } : {}),
        ...(from ? { from } : {}),
        ...(through ? { through } : {}),
        skip: n,
      });
      apply(criteria);
      show(result);
      page(n);
    });
  const loadInitial = useEffectEvent(load);
  useEffect(() => {
    loadInitial(0, all);
  }, []);
  useEffect(() => {
    if (!plan) return;
    const timer = setTimeout(() => prepare(undefined), Math.max(0, Date.parse(plan.expires) - Date.now()));
    return () => clearTimeout(timer);
  }, [plan]);
  const toggle = (v: HeldVersion, add: boolean) => {
    const next = new Map(items);
    if (add) next.set(v.id, v);
    else next.delete(v.id);
    select(next);
    prepare(undefined);
  };
  const results = [...items.values()],
    bytes = results.reduce((s, v) => s + v.bytes, 0);
  const over = bytes > 2 * 1024 ** 3 && results.length > 1;
  const submit = () =>
    run(async () => prepare(await client.files({ op: "caseExport", actor, hold: hold.id, versions: results.map((v) => v.id) })));
  const url = "/api/drive/preservation/" + plan?.id + "/";
  if (confirm)
    return (
      <>
        <h3>Review export</h3>
        <p>
          {items.size} {items.size === 1 ? "version" : "versions"} · {displayBytes(bytes)}. The manifest includes original names, contributor
          IDs, dates, sizes and checksums. Files are saved with neutral names ending in .bin.
        </p>
        <div className="files-case-scroll">
          {results.map((v) => (
            <div key={v.id} className="files-case-item">
              <span>
                <strong>{v.initialName}</strong>
                <small>
                  Version {v.version} · {displayBytes(v.bytes)} · {stamp(v.created)}
                </small>
                <small>{v.id}</small>
              </span>
            </div>
          ))}
        </div>
        <p>Use approved storage. A saved copy remains after case access ends.</p>
        {plan && (
          <section>
            <p role="status">Ready until {stamp(plan.expires)} in this session.</p>
            <div className="files-case-row">
              <a className="files-link" href={url + (plan.single ? "item" : "zip")}>
                {plan.single ? "Download original" : "Download ZIP"}
              </a>
              <a className="files-link" href={url + "manifest"}>
                Download manifest
              </a>
            </div>
          </section>
        )}
        <div className="files-case-bar">
          <Button
            disabled={busy}
            onClick={() => {
              prepare(undefined);
              check(false);
            }}
          >
            Edit selection
          </Button>
          <Button disabled={busy} variant="primary" onClick={submit}>
            {plan ? "Prepare again" : "Prepare export"}
          </Button>
        </div>
      </>
    );
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          load(0, q);
        }}
      >
        <div className="files-case-row">
          <Input
            aria-label="Search held versions"
            type="search"
            value={q.query}
            maxLength={160}
            placeholder="Name, file type, ID or checksum"
            onChange={(e) => set({ ...q, query: e.target.value })}
          />
          <Button disabled={busy} type="submit">
            Search
          </Button>
        </div>
        <CheckField className="files-case-line" checked={q.body} onChange={(e) => set({ ...q, body: e.target.checked })} label="Also search available text" />
        <details>
          <summary>Contributor and dates</summary>
          <div className="files-case-fields">
            <label>
              Contributor
              <Select value={q.by} onValueChange={(nextValue) => set({ ...q, by: nextValue })}>
                <option value="">Anyone</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              From UTC
              <Input type="date" value={q.from} onChange={(e) => set({ ...q, from: e.target.value })} />
            </label>
            <label>
              Through UTC
              <Input type="date" value={q.through} onChange={(e) => set({ ...q, through: e.target.value })} />
            </label>
          </div>
        </details>
      </form>
      {found && (
        <>
          {applied.body && applied.query.trim() && (
            <p>
              Checked {found.scanned} {found.scanned === 1 ? "version" : "versions"} on this page, up to 512 KiB of available text each.
              Incomplete, restricted or unavailable text in {found.unsearched}.
            </p>
          )}
          {found.rows.length ? (
            <div className="files-case-scroll" tabIndex={0} aria-label="Held versions">
              {found.rows.map((v) => (
                <div className="files-case-item" key={v.id}>
                  {hold.can.download && (
                    <CheckField checked={items.has(v.id)}
                      disabled={busy || (!items.has(v.id) && items.size >= 20)}
                      aria-label={"Export " + v.name + " version " + v.version}
                      onChange={(e) => toggle(v, e.target.checked)} />
                  )}
                  <div>
                    <strong>
                      {v.name} · Version {v.version}
                    </strong>
                    <small>
                      {name(v.author)} · {stamp(v.created)} · {displayBytes(v.bytes)}
                      {v.current ? " · Current" : ""}
                      {v.trashed ? " · In Trash" : ""}
                    </small>
                    {v.snippet && <p>{v.snippet}</p>}
                    <details>
                      <summary>Version details</summary>
                      <dl>
                        <dt>When held</dt>
                        <dd>{v.initialName}</dd>
                        <dt>File</dt>
                        <dd>{v.file}</dd>
                        <dt>Version</dt>
                        <dd>{v.id}</dd>
                        <dt>Type</dt>
                        <dd>{v.mediaType}</dd>
                        <dt>Checksum</dt>
                        <dd>{v.sha256}</dd>
                      </dl>
                    </details>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p>No matches on this page.</p>
          )}
          <Pages skip={skip} more={found.next !== undefined} limit={applied.body && applied.query.trim() ? 12 : 30} go={(n) => load(n, applied)}>
            <span>{found.rows.length} shown</span>
          </Pages>
        </>
      )}
      {hold.can.download ? (
        <>
          <div className="files-case-bar">
            <span>
              {items.size} of 20 selected · {displayBytes(bytes)}
            </span>
            <div className="files-case-row">
              <Button disabled={!items.size || busy} onClick={() => select(empty())}>
                Clear
              </Button>
              <Button disabled={!items.size || busy || over} variant="primary" onClick={() => check(true)}>
                Review export
              </Button>
            </div>
          </div>
          {over && <p role="alert">Choose up to 2 GiB together or one large original.</p>}
        </>
      ) : (
        <p>You have review access. Ask a workspace owner for separate permission to export originals.</p>
      )}
    </>
  );
}
