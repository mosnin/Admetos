import { IconAction } from "../../components/actions";
import { useEffect, useMemo, useState } from "react";
import { linkPath } from "./attachments";
import { useShell } from "../../lib/shell-context";
import { Button, CheckField, InputField, Modal, Select, TextControl } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { ClientError } from "../../client/port";
import type { DriveFileDetail } from "../../client/types";
import type { FileSuggestion } from "@admetos/contracts";
import { failed } from "./actions/feedback";
import {
  compare,
  compareLimit,
  compareText,
  editableText,
  nearby,
  patchFor,
  proposed,
  sourceText,
  surface,
  type Difference,
} from "./comparison";
import { FilesWindow } from "./window";
import { displayBytes, format } from "./formats";
import "./file-changes.css";

type Version = DriveFileDetail["versions"][number];

export function ChangeNote({ file, version, close, refresh }: { file: string; version: Version; close: () => void; refresh: () => void }) {
  const client = useClient();
  const [value, edit] = useState(version.note?.text ?? "");
  const [busy, wait] = useState(false),
    [error, report] = useState("");
  const save = async () => {
    if (!version.note?.editable || busy) return;
    wait(true);
    try {
      await client.files({ op: "versionNote", id: file, version: version.id, revision: version.note.revision, note: value });
      refresh();
      close();
    } catch (err) {
      report(
        err instanceof ClientError && err.code === "conflict"
          ? "The note changed. Reopen the latest version to try again."
          : failed(err, "Saving note"),
      );
      refresh();
    } finally {
      wait(false);
    }
  };
  return (
    <Modal
      open
      onClose={() => {
        if (!busy) close();
      }}
      title={"Change note for v" + version.version}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={busy || value.trim() === (version.note?.text ?? "")}>
            Save note
          </Button>
        </>
      }
    >
      <div className="files-change-note">
        <label>
          What changed?
          <TextControl rows={4} value={value} maxLength={400} onChange={(e) => edit(e.target.value)} />
        </label>
        <p>Readers with version history can see this note.</p>
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
type ComparedPair = { workspace: string; file: string; old: Version; newer: Version };
function DifferenceView({ data, pair }: { data: Difference; pair?: ComparedPair | undefined }) {
  const lineLink = (side: "old" | "newer", line: number | undefined) => {
    if (!line || !pair) return line;
    const v = pair[side];
    return (
      <a
        target="_blank"
        rel="noopener noreferrer"
        aria-label={"Open line " + line + " of v" + v.version}
        href={linkPath({ workspace: pair.workspace, id: pair.file, version: v.id, at: { line } })}
      >
        {line}
      </a>
    );
  };
  const [all, showAll] = useState(false);
  const [endings, showEndings] = useState(() => data.kind === "lines" && new Set(data.rows.map((row) => row.eol)).size > 1);
  const [source, track] = useState(data);
  const [page, go] = useState(0);
  if (source !== data) {
    track(data);
    go(0);
  }
  const lines = useMemo(() => (data.kind === "lines" ? (all ? data.rows : nearby(data.rows)) : []), [data, all]);
  const [query, find] = useState("");
  const cells = useMemo(
    () =>
      data.kind === "cells"
        ? data.rows.filter((r) =>
            [r.sheet, r.address, r.before, r.after].some((value) => value.toLowerCase().includes(query.toLowerCase())),
          )
        : [],
    [data, query],
  );
  const count = data.kind === "lines" ? lines.length : cells.length;
  const start = page * 120,
    end = start + 120;
  return (
    <div className="files-diff">
      <div className="files-compare-bar">
        {data.kind === "lines" ? (
          <>
            <strong>
              {data.added} added · {data.removed} removed
            </strong>
            <CheckField checked={all}
                onChange={(e) => {
                  showAll(e.target.checked);
                  go(0);
                }} label={<>{" "}
              Show all lines</>} />
            <CheckField checked={endings} onChange={(e) => showEndings(e.target.checked)} label="Line endings" />
          </>
        ) : (
          <>
            <strong>
              {data.count.toLocaleString()} {data.count === 1 ? "change" : "changes"}
              {data.count > 5000 ? " · showing first 5,000" : ""}
            </strong>
            <InputField
              aria-label="Find changed cells"
              type="search"
              value={query}
              onChange={(e) => {
                go(0);
                find(e.target.value);
              }}
              placeholder="Cell, sheet or value"
            />
          </>
        )}
        {count > 120 && (
          <div className="files-compare-pager">
            <Button size="sm" disabled={page === 0} onClick={() => go(page - 1)}>
              Previous
            </Button>
            {start + 1}–{Math.min(end, count)} of {count}
            <Button size="sm" disabled={end >= count} onClick={() => go(page + 1)}>
              Next
            </Button>
          </div>
        )}
      </div>
      <div className="files-diff-body" key={page}>
        {!count ? (
          <p className="files-change-empty">{query ? "No matching cells." : "No differences in the compared content."}</p>
        ) : data.kind === "cells" ? (
          <table>
            <thead>
              <tr>
                <th>Cell</th>
                <th>Before</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {cells.slice(start, end).map((r, i) => (
                <tr key={i}>
                  <th>
                    {r.sheet}
                    <small>{r.address}</small>
                  </th>
                  <td data-change="removed">{r.before || <em>Empty</em>}</td>
                  <td data-change="added">{r.after || <em>Empty</em>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          lines.slice(start, end).map((row, i) => {
            const prev = lines[start + i - 1];
            const gap = prev && row.a !== undefined && prev.a !== undefined && row.a > prev.a + 1;
            return (
              <div key={i} className="files-diff-line" data-gap={!!gap} data-change={row.kind}>
                <span>{lineLink("old", row.a)}</span>
                <span>{lineLink("newer", row.b)}</span>
                <span>{row.kind === "same" ? " " : row.kind === "added" ? "+" : "−"}</span>
                <code>
                  {row.value}
                  {endings && <small className="files-diff-eol">{row.eol}</small>}
                </code>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function Comparison({ file, old, newer }: { file: DriveFileDetail; old: Version; newer: Version }) {
  const client = useClient();
  const [difference, set] = useState<Difference | "loading" | "unavailable">("loading");
  const item = file.item;
  const { viewer } = useShell();
  const workspace = viewer?.workspace.id;
  const limit = compareLimit(item);
  const tooLarge = old.bytes > limit || newer.bytes > limit;
  const state = tooLarge ? "large" : difference;
  useEffect(() => {
    if (tooLarge) return;
    const ac = new AbortController(),
      signal = ac.signal;
    const read = async (v: Version) => surface(await client.driveRead(item.id, { version: v.id, limit, signal }), item, signal);
    void (async () => {
      const a = await read(old);
      const b = await read(newer);
      if (signal.aborted) return;
      // Parsing an office package may outlive a share or an older version.
      // Don't display a comparison if either source is no longer available.
      const fresh = await client.driveFile(item.id);
      if (
        fresh.external ||
        fresh.delivery?.denied.includes("download") ||
        [old, newer].some((v) => !fresh.versions.some((x) => x.id === v.id))
      )
        throw new Error("Version unavailable");
      if (!signal.aborted) set(compare(a, b));
    })().catch(() => {
      if (!signal.aborted) set("unavailable");
    });
    return () => ac.abort();
  }, [client, item, limit, old, newer, tooLarge]);
  if (typeof state === "string")
    return (
      <p role="status" className="files-change-empty">
        {state === "loading"
          ? "Comparing…"
          : state === "large"
            ? "Choose two versions smaller than " + displayBytes(limit) + " each."
            : "Can’t compare these versions. One may be unavailable, too complex or in a different format."}
      </p>
    );
  return (
    <DifferenceView
      data={state}
      pair={workspace && ["markdown", "code", "text"].includes(format(item).reader) ? { workspace, file: item.id, old, newer } : undefined}
    />
  );
}

export function CompareVersions({ file, active, close }: { file: DriveFileDetail; active: Version; close: () => void }) {
  const versions = file.versions;
  const { viewer } = useShell();
  const workspace = viewer?.workspace.id;
  const [from, setFrom] = useState(active.current ? versions[1]!.id : active.id);
  const [to, setTo] = useState(versions.find((v) => v.current)?.id ?? versions[0]!.id);
  const left = versions.find((v) => v.id === from),
    right = versions.find((v) => v.id === to);
  const select = (label: string, value: string, change: (v: string) => void) => (
    <label>
      {label}
      <Select value={value} onValueChange={(nextValue) => change(nextValue)}>
        {versions.map((v) => (
          <option key={v.id} value={v.id}>
            v{v.version} · {stamp(v.at)}
            {v.editor ? " · " + v.editor : ""}
          </option>
        ))}
      </Select>
    </label>
  );
  const doc = format(file.item).reader === "office";
  return (
    <FilesWindow title="Compare versions" onClose={close}>
      <header className="files-window-head">
        <IconAction className="files-glyph" aria-label="Close comparison" onClick={close}>
          ×
        </IconAction>
        <h2>Compare versions · {file.item.name}</h2>
      </header>
      <div className="files-compare">
        <div className="files-compare-bar">
          {select("From version", from, setFrom)}
          <Button
            size="sm"
            onClick={() => {
              setFrom(to);
              setTo(from);
            }}
          >
            Swap
          </Button>
          {select("To version", to, setTo)}
          {workspace && left && right && left !== right && (
            <div className="files-comparison-links">
              {[left, right].map((v) => (
                <a key={v.id} href={linkPath({ workspace, id: file.item.id, version: v.id })} target="_blank" rel="noopener noreferrer">
                  Open v{v.version}
                </a>
              ))}
            </div>
          )}
        </div>
        {(left?.note?.text || right?.note?.text) && (
          <div className="files-compare-notes">
            {[left, right].map((v, i) => (
              <p key={i}>
                <b>v{v?.version}</b> · {v?.note?.text || "No change note"}
              </p>
            ))}
          </div>
        )}
        {doc && (
          <p className="files-compare-hint">
            Compares extracted text or visible worksheet values and Excel formulas. Formatting, charts, objects and hidden sheets are
            excluded.
          </p>
        )}
        {left && right && left !== right ? (
          <Comparison key={from + to} old={left} newer={right} file={file} />
        ) : (
          <p className="files-change-empty">Choose two different versions.</p>
        )}
      </div>
    </FilesWindow>
  );
}

type SuggestionProps = { file: DriveFileDetail; v: Version; locked: boolean; refresh: () => void };
export function Suggestions({ file, v, locked, refresh }: SuggestionProps) {
  const id = file.item.id,
    version = v.id;
  const [open, show] = useState(false);
  const data = useResource("files:suggestions:" + id + ":" + version, (c) => c.files({ op: "suggestions", id, version }));
  const visible = !data.error && data.data?.version === version ? data.data : null;
  if (!visible || (!visible.canSuggest && !visible.items.length)) return null;
  const pending = visible.items.filter((p) => p.state === "pending");
  const label = pending.length ? "Suggested edits (" + pending.length + ")" : visible.items.length ? "Suggested edits" : "Suggest an edit";
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          show(true);
          data.reload();
        }}
      >
        {label}
      </Button>
      {open && (
        <SuggestDocument
          file={file}
          v={v}
          locked={locked}
          items={visible.items}
          canSuggest={visible.canSuggest}
          canDecide={visible.canDecide}
          refresh={() => {
            data.reload();
            refresh();
          }}
          close={() => show(false)}
        />
      )}
    </>
  );
}

const decisionNames = {
  pending: "Needs review",
  accepted: "Accepted",
  withdrawn: "Withdrawn",
  rejected: "Rejected",
  superseded: "Version changed",
};
function SuggestDocument({
  file,
  v,
  items,
  locked,
  refresh,
  close,
  canSuggest,
  canDecide,
}: SuggestionProps & { items: FileSuggestion[]; close: () => void; canSuggest: boolean; canDecide: boolean }) {
  const client = useClient();
  const [source, load] = useState<string>();
  const [text, write] = useState(""),
    [comment, message] = useState("");
  const [selection, choose] = useState(items.find((x) => x.state === "pending")?.id ?? items[0]?.id ?? "");
  const [busy, wait] = useState(false),
    [error, report] = useState("");
  const [discard, check] = useState(false);
  const { id } = file.item,
    version = v.id;
  const selected = items.find((s) => s.id === selection);
  const directory = useResource("members", (c) => c.members());
  const author = (s: FileSuggestion) => (s.mine ? "You" : (directory.data?.members.find((m) => m.id === s.author)?.name ?? "Contributor"));
  useEffect(() => {
    const ac = new AbortController();
    void client
      .driveRead(id, { version, limit: 512 * 1024, signal: ac.signal })
      .then((bytes) => {
        const input = sourceText(bytes);
        if (!ac.signal.aborted) {
          load(input);
          write(editableText(input));
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) report("Couldn’t open the reviewed text. Check that this version is available as UTF-8.");
      });
    return () => ac.abort();
  }, [id, version, client]);
  const patch = useMemo(() => (source !== undefined && !selected ? patchFor(source, text) : null), [source, selected, text]);
  const preview = selected ?? patch;
  const side = useMemo(() => {
    if (!preview || source === undefined) return null;
    try {
      return compareText(source, proposed(source, preview));
    } catch {
      return null;
    }
  }, [preview, source]);
  const tooLarge = !!(
    patch &&
    (patch.replacement.length > 3000 || new TextEncoder().encode(JSON.stringify({ ...patch, comment })).length > 15000)
  );
  const dirty = !!patch || !!comment.trim();
  const [pending, change] = useState<string>();
  const go = (value: string) => {
    if (dirty) {
      change(value);
      check(true);
      return;
    }
    if (value === "close") close();
    else choose(value);
  };
  const send = async (decision?: "accept" | "reject" | "withdraw") => {
    if (source === undefined || busy) return;
    wait(true);
    report("");
    try {
      if (decision && selected) {
        await client.files({ op: "resolveSuggestion", id, version, decision, proposal: selected.id });
      } else if (patch && !tooLarge) {
        await client.files({ op: "suggest", id, version, ...patch, comment });
      } else return;
      refresh();
      close();
    } catch (err) {
      report(
        err instanceof ClientError && err.code === "conflict"
          ? "This file or suggestion changed. Save any text you need and reopen the latest version."
          : failed(err, "Updating suggestion"),
      );
    } finally {
      wait(false);
    }
  };
  return (
    <FilesWindow
      title="Suggested edits"
      onClose={() => {
        if (!busy) go("close");
      }}
    >
      <header className="files-window-head">
        <IconAction aria-label="Close suggestions" className="files-glyph" disabled={busy} onClick={() => go("close")}>
          ×
        </IconAction>
        <h2>
          Suggested edits · {file.item.name} · v{v.version}
        </h2>
      </header>
      <div className="files-compare">
        <div className="files-compare-bar">
          {items.length > 0 && (
            <label>
              Suggestion
              <Select value={selection} onValueChange={(nextValue) => go(nextValue)}>
                {canSuggest && <option value="">New edit</option>}
                {items.map((s) => (
                  <option key={s.id} value={s.id}>
                    {author(s)} · {stamp(s.created)} · {decisionNames[s.state]}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {selected && (
            <strong>
              {author(selected)} · {decisionNames[selected.state]}
            </strong>
          )}
          {selected && canSuggest && (
            <Button size="sm" onClick={() => go("")}>
              Suggest another edit
            </Button>
          )}
        </div>
        {error && (
          <p className="files-warning" role="alert">
            {error}
          </p>
        )}
        {source === undefined ? (
          !error && <p className="files-change-empty">Opening original…</p>
        ) : (
          <>
            {!selected && canSuggest && (
              <label className="files-proposal-compose">
                Edit the text below to suggest a change
                <TextControl spellCheck aria-label="Proposed text" value={text} onChange={(e) => write(e.target.value)} disabled={busy} />
              </label>
            )}
            {selected?.comment && <p className="files-compare-hint">{selected.comment}</p>}
            {side ? (
              <DifferenceView data={side} />
            ) : (
              <p className="files-change-empty">
                {preview ? "This change is too large to compare. Try a smaller edit." : "Changes will appear here as you type."}
              </p>
            )}
            {!selected && canSuggest && (
              <div className="files-compare-bar">
                <label>
                  Reason{" "}
                  <InputField type="text" maxLength={400} value={comment} onChange={(e) => message(e.target.value)} placeholder="Optional" />
                </label>
                <small>
                  {tooLarge ? "Suggest a smaller change, up to 3,000 characters." : "Only an editor can apply this suggestion."}
                </small>
                <Button disabled={busy || !patch || !side || tooLarge} variant="primary" onClick={() => send()}>
                  Submit suggestion
                </Button>
              </div>
            )}
            {selected?.state === "pending" && (
              <div className="files-compare-bar">
                {canDecide && (
                  <small>
                    {locked
                      ? "Unlock the file to accept changes."
                      : "Accepting saves a new version, keeps this one and closes other suggestions on it."}
                  </small>
                )}
                {selected.mine && (
                  <Button disabled={busy} onClick={() => send("withdraw")}>
                    Withdraw
                  </Button>
                )}
                {canDecide && (
                  <>
                    <Button disabled={busy} onClick={() => send("reject")}>
                      Reject
                    </Button>
                    <Button disabled={busy || !side || locked} variant="primary" onClick={() => send("accept")}>
                      Accept and save
                    </Button>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
      <Modal
        open={discard}
        onClose={() => check(false)}
        title="Discard this unsent edit?"
        footer={
          <>
            <Button onClick={() => check(false)}>Keep editing</Button>
            <Button
              onClick={() => {
                check(false);
                message("");
                write(editableText(source ?? ""));
                if (pending === "close") close();
                else choose(pending ?? "");
              }}
            >
              Discard
            </Button>
          </>
        }
      >
        Your original file will stay unchanged.
      </Modal>
    </FilesWindow>
  );
}
