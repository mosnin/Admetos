import { personalAudience } from "../../lib/files-destination";
import { useEffect, useRef, useState } from "react";
import { Button, Input, Modal } from "../../components/ui";
import { Folder, Upload } from "../../components/icons";
import { useShell } from "../../lib/shell-context";
import { useClient } from "../../lib/data";
import { displayBytes } from "./formats";
import { readExport, type InputSet } from "./import-reader";
import { exclusion, reviewExport, rootNameValid, type ImportPlan, type ImportRow, type Preferences, type Feedback } from "./import-plan";
import { summary, discardPending, exportReport, startRun, transferExport, recheckReport, type ImportRun } from "./import-run";
import { incrementalCost, dollars } from "./pricing";
import "./imports.css";

const labels = {
  verified: "Verified",
  changed: "Changed",
  shared: "Shared",
  unavailable: "Unavailable",
  pending: "Waiting for checks",
  ready: "Ready",
  failed: "Retry",
  skipped: "Skipped",
  linked: "Shortcut added",
};
const plural = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");
type Tab = "all" | "attention" | "copies";
function rowText(row: ImportRow, prefs: Preferences) {
  return (
    exclusion(row, prefs) ||
    row.reason ||
    (row.state !== "ready"
      ? row.renamed
        ? "Saved as " + row.path
        : row.kind === "shortcut"
          ? "Link to " + row.target?.path
          : row.format
      : row.kind === "shortcut"
        ? "Link to " + row.target?.path
        : row.renamed
          ? "Renamed to " + row.path
          : row.known
            ? "Already in Files"
            : row.same
              ? "Matches " + row.same
              : row.foreign
                ? "Different owner"
                : row.format)
  );
}
function Results({ plan, prefs }: { plan: ImportPlan; prefs: Preferences }) {
  const [tab, filter] = useState<Tab>("all");
  const [max, show] = useState(40);
  const [query, type] = useState("");
  const rows = plan.rows.filter((r) => {
    if (query.trim() && !r.source.path.toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (tab === "copies") return r.known || r.same || r.renamed;
    if (tab === "attention") return !!exclusion(r, prefs) || !["ready", "linked", "verified"].includes(r.state);
    return true;
  });
  return (
    <>
      <div className="files-import-filter">
        <Input
          type="search"
          placeholder="Find a path"
          aria-label="Find a path"
          value={query}
          onChange={(e) => {
            type(e.target.value);
            show(40);
          }}
        />
        <select
          value={tab}
          aria-label="Filter import results"
          onChange={(e) => {
            filter(e.target.value as Tab);
            show(40);
          }}
        >
          <option value="all">All items</option>
          <option value="attention">Needs review</option>
          <option value="copies">Matches & renames</option>
        </select>
      </div>
      <ul className="files-import-rows" aria-label="Export entries">
        {rows.slice(0, max).map((row, i) => {
          const state = exclusion(row, prefs) ? "skipped" : row.state;
          return (
            <li key={i} data-result={state}>
              <span>
                <b dir="auto">{row.source.path}</b>
                <small>{rowText(row, prefs)}</small>
              </span>
              <small>{row.kind === "file" ? displayBytes(row.source.bytes) : row.format}</small>
              <span>{labels[state]}</span>
            </li>
          );
        })}
        {!rows.length && <li>No entries here.</li>}
        {rows.length > max && (
          <li>
            <Button size="sm" onClick={() => show((v) => v + 100)}>
              Show more ({rows.length - max})
            </Button>
          </li>
        )}
      </ul>
    </>
  );
}
const download = (report: unknown) => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "Files import report.json";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};
type Verification = Awaited<ReturnType<typeof recheckReport>>;
export default function Imports({ close, open }: { close: () => void; open: (id: string, personal: boolean) => void }) {
  const { viewer } = useShell();
  const client = useClient();
  const [plan, setPlan] = useState<ImportPlan>();
  const [run, started] = useState<ImportRun>();
  const [external, checked] = useState<Verification>();
  const [manifest, index] = useState<File>();
  const [prefs, update] = useState<Preferences>({ includeOthers: false, skipKnown: false, links: true });
  const [name, rename] = useState("Drive import · " + new Date().toISOString().slice(0, 10));
  const [busy, progress] = useState<{ phase: string; current: number; total: number }>();
  const [error, fail] = useState("");
  const [confirm, ask] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const dismiss = useRef<() => void>(() => {});
  useEffect(() => {
    const dialog = content.current?.closest("dialog");
    const onEscape = (e: Event) => {
      e.preventDefault();
      dismiss.current();
    };
    dialog?.addEventListener("cancel", onEscape);
    return () => dialog?.removeEventListener("cancel", onEscape);
  }, []);
  useEffect(() => {
    content.current?.scrollTo({ top: 0 });
  }, [!!busy, confirm]);
  const control = useRef<AbortController | null>(null),
    source = useRef<InputSet | null>(null),
    active = useRef<ImportRun | null>(null);
  const zip = useRef<HTMLInputElement>(null),
    dir = useRef<HTMLInputElement>(null),
    report = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => {
      control.current?.abort();
      void source.current?.close();
      if (active.current) void discardPending(client, active.current);
    },
    [client],
  );
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy?.phase !== undefined]);
  if (!viewer) return null;
  const { person, workspace } = viewer;
  const actor = { workspace: workspace.id, person: person.id };
  const personal = workspace.personal;
  const begin = async (work: (signal: AbortSignal, feedback: Feedback) => Promise<void>) => {
    if (control.current) return;
    const c = new AbortController();
    control.current = c;
    fail("");
    ask(false);
    progress({ phase: "Checking files", current: 0, total: 1 });
    let last = 0;
    const feedback: Feedback = (phase, current, total) => {
      if (performance.now() - last > 65 || current === total) {
        last = performance.now();
        progress({ phase, current, total });
      }
    };
    try {
      await work(c.signal, feedback);
    } catch (e) {
      if (c.signal.aborted) fail(active.current ? "Import paused. Keep this tab open to resume." : "Review cancelled.");
      else if (e instanceof Error && e.constructor === Error && e.message.length <= 155) fail(e.message);
      else fail("Couldn’t check this export or account. Check the format and connection, then try again.");
    } finally {
      control.current = null;
      progress(undefined);
    }
  };
  const pick = (input: HTMLInputElement, mode: "archive" | "folder" | "check") => {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length) return;
    void begin(async (signal, feedback) => {
      if (mode === "check") {
        checked(await recheckReport(client, files[0]!, actor, signal, feedback));
        return;
      }
      const data = await readExport(files, mode, signal);
      try {
        const review = await reviewExport(client, data, actor, person.email, signal, feedback, manifest);
        signal.throwIfAborted();
        source.current = data;
        setPlan(review);
      } catch (e) {
        await data.close();
        throw e;
      }
    });
  };
  const copy = () => {
    if (!plan || busy) return;
    const job = run ?? startRun(name, personal, prefs);
    active.current = job;
    started(job);
    void begin((signal, feedback) => transferExport(client, plan, job, signal, feedback));
  };
  const cancel = () => {
    if (busy) {
      control.current?.abort();
      return;
    }
    if (run && (!run.finished || run.handles.size) && !confirm) {
      ask(true);
      return;
    }
    close();
  };
  dismiss.current = cancel;
  const root = run?.folders.get("");
  const info = plan && summary(plan, prefs);
  const selected = info?.selected ?? [];
  const matched = plan?.rows.filter((r) => r.same || r.known || r.renamed).length ?? 0;
  const verified = info?.files.filter((r) => r.state === "verified").length ?? 0;
  const linked = info?.shortcuts.filter((r) => r.state === "linked").length ?? 0;
  const pending = selected.filter((r) => !["linked", "verified"].includes(r.state)).length;
  const issueFolders = run ? [...run.folders.values()].filter((f) => f.state !== "verified").length : 0;
  const price = plan && info && incrementalCost(plan.usage, info.bytes);
  const blocked =
    !!plan && !!price && (price.amount > plan.usage.quota || (!!plan.usage.writesHeld && price.amount > (plan.usage.freeBytes ?? 0)));
  const review = !!run && run.finished && (pending > 0 || issueFolders > 0);
  return (
    <Modal
      open
      wide
      title={
        external
          ? "Verify import report"
          : !plan
            ? "Import from Drive"
            : !run
              ? "Review import"
              : busy
                ? "Importing files"
                : !run.finished
                  ? "Import paused"
                  : "Import report"
      }
      onClose={cancel}
      footer={
        busy ? (
          <Button onClick={cancel}>{run ? "Pause import" : "Cancel review"}</Button>
        ) : confirm ? (
          <>
            <Button onClick={() => ask(false)}>Keep open</Button>
            <Button variant="primary" onClick={cancel}>
              End import
            </Button>
          </>
        ) : (
          <div className="files-import-actions">
            {plan && <Button onClick={() => download(exportReport(plan, name, prefs, run))}>Download report</Button>}
            <Button onClick={cancel}>{external || run?.finished ? "Done" : "Cancel"}</Button>
            {plan && !run && (
              <Button variant="primary" disabled={!rootNameValid(name) || !selected.length || blocked} onClick={copy}>
                Start import
              </Button>
            )}
            {plan && run && (!run.finished || review) && (
              <Button variant="primary" onClick={copy}>
                {!run.finished ? "Resume import" : "Retry & verify"}
              </Button>
            )}
            {root && run?.finished && root.state === "verified" && (
              <Button variant={review ? "secondary" : "primary"} onClick={() => open(root.receipt.id, run.personal)}>
                Open folder
              </Button>
            )}
          </div>
        )
      }
    >
      <div className="files-import files-form-stack" ref={content}>
        {!!error && <p role="alert">{error}</p>}
        {confirm && (
          <p role="alert">
            End this transfer? Completed files will stay in Files. Remaining uploads will be cancelled. Download the report before leaving
            to keep your progress details.
          </p>
        )}
        {busy ? (
          <div className="files-import-progress" role="status">
            <h3>{busy.phase}</h3>
            <progress max={Math.max(1, busy.total)} value={busy.current} />
            <p>
              {busy.total > 2001 ? displayBytes(busy.current) + " of " + displayBytes(busy.total) : busy.current + " of " + busy.total} ·
              Keep this tab open.
            </p>
          </div>
        ) : external ? (
          <>
            <h3>
              {external.filter((f) => f.state === "verified").length} of {external.length} saved entries verified
            </h3>
            <p>
              Checked the saved file and folder receipts in this report. Entries that were skipped and personal shortcuts have no content
              receipt. Keep your original export until you’ve reviewed all differences.
            </p>
            <ul className="files-import-rows">
              {external.map(({ item, state }, i) => (
                <li key={i} data-result={state}>
                  <b dir="auto">{item.name}</b>
                  <span />
                  <span>{labels[state]}</span>
                </li>
              ))}
            </ul>
          </>
        ) : !plan ? (
          <>
            <div>
              <h3>Bring your files into {workspace.name}</h3>
              <p>
                Choose ZIPs from Google Takeout or an extracted Drive folder. Files checks what will copy before uploading. No Google
                sign-in is needed.
              </p>
            </div>
            <div className="files-import-source">
              <button onClick={() => zip.current?.click()}>
                <Upload size={22} />
                <b>Takeout ZIPs</b>
                <small>Up to 20 archives</small>
              </button>
              <button onClick={() => dir.current?.click()}>
                <Folder size={22} />
                <b>Exported folder</b>
                <small>For larger originals</small>
              </button>
            </div>
            <input
              type="file"
              hidden
              ref={zip}
              multiple
              accept=".zip"
              aria-label="Choose Takeout ZIPs"
              onChange={(e) => pick(e.currentTarget, "archive")}
            />
            <input
              type="file"
              hidden
              ref={(el) => {
                dir.current = el;
                el?.setAttribute("webkitdirectory", "");
              }}
              multiple
              aria-label="Choose exported folder"
              onChange={(e) => pick(e.currentTarget, "folder")}
            />
            <input
              type="file"
              hidden
              ref={report}
              accept=".json"
              aria-label="Choose import report"
              onChange={(e) => pick(e.currentTarget, "check")}
            />
            <p>
              Review up to 2,000 items and 8 GiB at a time. Files reads ZIP entries in parts up to your account’s upload limit.
              It compares sizes and checksums with your library. File contents stay on this device until you choose Start import.
            </p>
            <details>
              <summary>Export types and optional metadata</summary>
              <p>
                Export Google Docs, Sheets and Slides as Office files, open formats or PDFs. Native cloud pointers cannot be opened offline.
                Other people’s access, comments and earlier versions stay with the original provider.
              </p>
              <p>
                For owner hints, integrity checks and local shortcuts, include <code>filename.metadata.json</code> siblings or choose an
                index before selecting the export. Each index item needs an exact relative path. Files ignores provider permissions.
              </p>
              <label>
                Optional metadata index
                <Input type="file" accept=".json" onChange={(e) => index(e.target.files?.[0])} />
              </label>
              {manifest && <p>Using {manifest.name}</p>}
            </details>
            <button className="files-link" onClick={() => report.current?.click()}>
              Verify a previous import report
            </button>
          </>
        ) : (
          info &&
          price && (
            <>
              <dl className="files-import-totals">
                <div>
                  <dt>{run ? "Verified files" : "Files to copy"}</dt>
                  <dd>
                    {run ? verified + " / " : ""}
                    {info.files.length}
                  </dd>
                </div>
                <div>
                  <dt>Selected size</dt>
                  <dd>{displayBytes(info.bytes)}</dd>
                </div>
                <div>
                  <dt>Skipped</dt>
                  <dd>{plan.rows.length - selected.length}</dd>
                </div>
              </dl>
              {!run ? (
                <>
                  <label>
                    {personal ? "New folder in My files" : "New private folder"}
                    <Input value={name} maxLength={255} onChange={(e) => rename(e.target.value)} />
                  </label>
                  {!rootNameValid(name) && <p role="alert">Enter a valid name without slashes or leading and trailing spaces.</p>}
                  <p>
                    {personal ? "My files" : "Only me"} · {workspace.name} · {person.email}. A fresh folder keeps the import separate from
                    existing files. Access lists won’t transfer. {personal && personalAudience}{" "}
                    {plural(info.folders.length, "nested folder")} and {plural(info.shortcuts.length, "shortcut")} selected.
                  </p>
                  <div className="files-import-choices">
                    {matched > 0 && (
                      <p>
                        {plural(matched, "matching or renamed item")}. Repeated paths with identical bytes are skipped. Same names with
                        different contents get a number.
                      </p>
                    )}
                    {plan.rows.some((r) => r.known) && (
                      <label>
                        <input
                          type="checkbox"
                          checked={prefs.skipKnown}
                          onChange={(e) => update({ ...prefs, skipKnown: e.target.checked })}
                        />
                        Skip files with matching content already in Files
                      </label>
                    )}
                    {!!plan.ignoredAccounts && (
                      <label>
                        <input
                          type="checkbox"
                          checked={prefs.includeOthers}
                          onChange={(e) => update({ ...prefs, includeOthers: e.target.checked })}
                        />
                        Include files marked as owned by {plan.ignoredAccounts} other account{plan.ignoredAccounts === 1 ? "" : "s"}
                      </label>
                    )}
                    {plan.rows.some((r) => r.target) && (
                      <label>
                        <input type="checkbox" checked={prefs.links} onChange={(e) => update({ ...prefs, links: e.target.checked })} />
                        Rebuild shortcuts to verified copies for me
                      </label>
                    )}
                    <p>
                      Owner information is an unverified hint. Only copy files you have the right to keep.{" "}
                      {plan.source.outside > 0 &&
                        plan.source.outside + (plan.source.outside === 1 ? " entry" : " entries") + " outside Drive ignored."}
                    </p>
                  </div>
                  <p>
                    Up to {displayBytes(price.amount)} of {displayBytes(plan.usage.quota)} including reservations.{" "}
                    {price.monthly > 0 &&
                      "Projected storage cost " +
                        dollars(price.monthly) +
                        " over 30 days. Additional cost today up to " +
                        dollars(price.increase) +
                        "."}
                  </p>
                  {blocked && (
                    <p role="alert">This import exceeds your current storage or billing limit. Choose a smaller batch or review Storage.</p>
                  )}
                </>
              ) : (
                <>
                  <h3>
                    {run.name} · {personal ? "My files" : "Only me"}
                  </h3>
                  <p role="status">
                    {plural(linked, "shortcut")} added.{" "}
                    {pending + issueFolders
                      ? "Some entries need review. Check the report before removing any originals."
                      : "Saved copies match the selected file versions and checksums."}{" "}
                    {run.finished ? "" : "Keep this tab open to resume."}
                  </p>
                  {issueFolders > 0 && <p role="alert">{plural(issueFolders, "destination folder")} pending verification.</p>}
                </>
              )}
              <Results plan={plan} prefs={prefs} />
            </>
          )
        )}
      </div>
    </Modal>
  );
}
