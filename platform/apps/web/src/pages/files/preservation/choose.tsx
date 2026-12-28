import { useEffect, useState } from "react";
import type { HoldCase, HoldItem, HoldPreview, HoldTerm } from "@admetos/contracts";
import { Button, Input } from "../../../components/ui";
import { useClient } from "../../../lib/data";
import { displayBytes } from "../formats";
import { Pages, stamp, Term, useCases } from "./tools";
export function Choose({ base }: { base: HoldCase | undefined }) {
  const { run, actor, busy, updated } = useCases(),
    client = useClient();
  const [list, set] = useState<HoldItem[]>([]),
    [more, moreItems] = useState(false),
    [skip, page] = useState(0);
  const [selected, select] = useState(new Set<string>()),
    [query, edit] = useState(""),
    [applied, appliedTo] = useState("");
  const [reference, setRef] = useState(base?.reference ?? ""),
    [days, change] = useState<HoldTerm>(90);
  const [summary, show] = useState<HoldPreview>(),
    [checked, check] = useState(false);
  function load(n: number, q: string) {
    run(async () => {
      const data = await client.files({ op: "casePick", query: q, actor, skip: n });
      set(data.items);
      page(n);
      moreItems(data.more);
      appliedTo(q);
    });
  }
  useEffect(() => {
    load(0, "");
  }, []);
  const proposal = {
    actor,
    days,
    files: [...selected],
    reference: reference.trim(),
    ...(base ? { add: { hold: base.id, revision: base.revision } } : {}),
  };
  const review = () =>
    run(async () => {
      const res = await client.files({ op: "casePreview", ...proposal });
      check(false);
      show(res);
    });
  const create = () =>
    run(async () => {
      if (!summary || !checked) return;
      const h = await client.files({ op: "caseCreate", ...proposal, review: summary.review, expires: summary.expires });
      updated(h, base ? "Selected files added to the hold." : "Hold active. All available and future versions are protected.");
    });
  const valid = /^[a-z0-9][a-z0-9. _-]{2,47}$/i.test(reference.trim());
  const toggle = (id: string, on: boolean) => {
    const items = new Set(selected);
    if (on) items.add(id);
    else items.delete(id);
    select(items);
  };
  const row = (r: HoldItem) => (
    <span>
      <strong>{r.name}</strong>
      <small>
        {r.space === "workspace" ? "Workspace" : "Team"}
        {r.trashed ? " · In Trash" : ""} · {r.versions} {r.versions === 1 ? "version" : "versions"} · {displayBytes(r.bytes)}
      </small>
      <small>{r.id}</small>
    </span>
  );
  if (summary)
    return (
      <>
        <section>
          <h3>Review {reference}</h3>
          <dl>
            <dt>Files selected</dt>
            <dd>{summary.items.length}</dd>
            <dt>Existing versions</dt>
            <dd>{summary.versions}</dd>
            <dt>Total version sizes</dt>
            <dd>{displayBytes(summary.bytes)}</dd>
            <dt>Hold until</dt>
            <dd>{stamp(summary.until)}</dd>
          </dl>
          <div className="files-case-scroll" tabIndex={0} aria-label="Files to preserve">
            {summary.items.map((item) => (
              <div className="files-case-item" key={item.id}>
                {row(item)}
              </div>
            ))}
          </div>
        </section>
        <p>
          All available versions and future revisions of these files will be protected from permanent deletion and history cleanup. Storage stays
          in use. Shared bytes count once.
        </p>
        <p>
          This hold survives member departure. If the workspace closes, the service keeps protected originals outside the live library until the
          term ends. Early release requires another manager’s approval.
        </p>
        <label className="files-case-line">
          <input type="checkbox" checked={checked} onChange={(e) => check(e.target.checked)} />
          I’m authorized to preserve these files for the stated term.
        </label>
        <div className="files-case-bar">
          <Button disabled={busy} onClick={() => show(undefined)}>
            Edit selection
          </Button>
          <Button variant="primary" disabled={!checked || busy} onClick={create}>
            {base ? "Confirm additions" : "Start hold"}
          </Button>
        </div>
      </>
    );
  return (
    <>
      {base ? (
        <h3>Add files to {reference}</h3>
      ) : (
        <section>
          <div className="files-case-fields">
            <label>
              Case reference
              <Input value={reference} maxLength={48} onChange={(e) => setRef(e.target.value)} autoComplete="off" placeholder="CASE-104" />
            </label>
            <Term days={days} change={change} />
          </div>
          <p>Use a non-sensitive reference of 3–48 letters, numbers, spaces, periods, underscores or hyphens.</p>
        </section>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          load(0, query.trim());
        }}
        className="files-case-row"
      >
        <Input
          aria-label="Find shared files"
          type="search"
          placeholder="Search by name or file ID"
          maxLength={160}
          value={query}
          onChange={(e) => edit(e.target.value)}
        />
        <Button disabled={busy} type="submit">
          Find files
        </Button>
      </form>
      <p>Choose up to 100 shared workspace or team files at a time. Private files, app attachments and limited folders are excluded.</p>
      <div className="files-case-scroll">
        {list.map((r) => (
          <label key={r.id} className="files-case-item">
            <input
              type="checkbox"
              aria-label={"Preserve " + r.name}
              checked={selected.has(r.id)}
              disabled={busy || (!selected.has(r.id) && selected.size >= 100)}
              onChange={(e) => toggle(r.id, e.target.checked)}
            />
            {row(r)}
          </label>
        ))}
        {!list.length && !busy && <p>No eligible files found.</p>}
      </div>
      <Pages skip={skip} more={more} go={(n) => load(n, applied)} limit={30}>
        <span>{selected.size} selected</span>
      </Pages>
      <div className="files-case-bar">
        <Button disabled={busy || !selected.size} onClick={() => select(new Set())}>
          Clear selection
        </Button>
        <Button variant="primary" disabled={busy || !selected.size || !valid} onClick={review}>
          Review hold
        </Button>
      </div>
    </>
  );
}
