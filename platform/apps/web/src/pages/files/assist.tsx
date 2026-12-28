import { useState } from "react";
import type { FilesLabel, LabelIdea, MoveAccess, MoveIdea } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { Button, Modal } from "../../components/ui";
import { useClient, useOnline, useResource } from "../../lib/data";
import { useShell } from "../../lib/shell-context";
import { useOrganizer } from "./organization";
import type { Commands } from "./commands";
import { failed } from "./actions";
import { fileIntent } from "./action-intent";
import "./assist.css";

type Row = { item: DriveItem; idea?: MoveIdea; classification?: LabelIdea; star?: boolean; reason: string; skip: boolean };
type Outcome = { id: string; ok: boolean; message: string; undo?: () => Promise<boolean> };
const category: Record<MoveAccess["kind"], string> = {
  person: "person",
  team: "team",
  link: "anyone with a link",
  guest: "guest",
  memory: "agent memory",
  shareLock: "managers control sharing",
  agent: "agent",
  workspace: "workspace",
};
function Changes({ list, add }: { list: MoveAccess[]; add: boolean }) {
  if (!list.length) return null;
  return (
    <div className="files-plan-audience">
      <b>{add ? "Will inherit" : "Will leave"}</b>
      {" · "}
      {list
        .map((a) => a.count + " × " + category[a.kind] + (a.kind === "memory" || a.kind === "shareLock" ? "" : " (" + a.role + ")"))
        .join(", ")}
    </div>
  );
}
const choices = (label: FilesLabel) =>
  [...label.choices].sort(
    (a, b) => Number(/confidential|sensitive|restricted|private/i.test(b)) - Number(/confidential|sensitive|restricted|private/i.test(a)),
  );
const chooseDefault = (label: FilesLabel) => {
  const candidate = choices(label).find((t) => /^(sensitive|restricted|private|confidential|highly confidential)$/i.test(t));
  return candidate ? "set:" + candidate : "";
};
function ReviewLine({
  row,
  picked,
  choice,
  select,
  pick,
  label,
  outcome,
  disabled,
}: {
  row: Row;
  picked: boolean;
  choice: string;
  select: (value: string) => void;
  pick: () => void;
  label?: FilesLabel;
  outcome?: Outcome;
  disabled: boolean;
}) {
  const { item, idea, classification } = row;
  const move = idea?.move,
    tag = classification?.result;
  const confidence = move?.confidence ?? tag?.confidence;
  return (
    <li className="files-plan-row" data-picked={picked} data-skip={row.skip}>
      <header>
        <label>
          {!outcome && !row.skip && (
            <input aria-label={"Include " + item.name} type="checkbox" checked={picked} disabled={disabled} onChange={pick} />
          )}
          <b dir="auto">{item.name}</b>
        </label>
        {outcome ? (
          <strong data-success={outcome.ok}>{outcome.message}</strong>
        ) : confidence ? (
          <span>{confidence === "exact" ? "Exact name" : confidence === "high" ? "High confidence" : "Medium confidence"}</span>
        ) : null}
      </header>
      <p>
        {row.skip ? "Skipped · " : ""}
        {row.reason}
        {tag?.partial ? " · Partial sample" : ""}
        {tag?.dismissed ? " · Previously dismissed" : ""}
      </p>
      {move && (
        <>
          <p className="files-plan-path" dir="auto">
            {move.from} <span aria-hidden>→</span> <b>{move.to}</b>
          </p>
          <Changes list={move.add} add />
          <Changes list={move.remove} add={false} />
          {!move.add.length && !move.remove.length && <small>No change to inherited grants</small>}
        </>
      )}
      {label && tag && !outcome && (
        <>
          <p>
            {label.name} · {tag.previous ?? "Unlabeled"}
            {tag.protected ? " · Managed by an administrator" : ""}
          </p>
          <select
            aria-label={"Decision for " + item.name}
            disabled={disabled}
            value={choice}
            onChange={(e) => {
              select(e.target.value);
              if (!picked) pick();
            }}
          >
            <option value="" disabled>
              Choose a decision
            </option>
            {!tag.protected &&
              choices(label).map((v) => (
                <option key={v} disabled={tag.previous === v} value={"set:" + v}>
                  Apply · {v}
                </option>
              ))}
            <option value="dismiss">Dismiss for me · False positive</option>
            <option value="appeal">Request manager review</option>
          </select>
        </>
      )}
    </li>
  );
}

export function PlanActions({ items, c }: { items: DriveItem[]; c: Commands }) {
  const client = useClient(),
    online = useOnline(),
    org = useOrganizer();
  const { viewer } = useShell();
  const [request, ask] = useState(""),
    [rows, review] = useState<Row[]>(),
    [results, report] = useState<Outcome[]>(),
    [busy, wait] = useState(false),
    [error, say] = useState(""),
    [selected, choose] = useState<string[]>([]),
    [decisions, decide] = useState<Record<string, string>>({}),
    [labelId, select] = useState(org.profile.labels[0]?.id ?? "");
  const labels = org.profile.labels;
  const label = labels.find((l) => l.id === labelId);
  const intent = fileIntent(request);
  const classify = intent?.op === "classify";
  const close = () => {
    if (!busy) c.planActions(undefined);
  };
  const files = items.map((i) => ({ id: i.id, version: i.versionId! }));
  const count = selected.length;
  const preview = async () => {
    say("");
    if (!intent) {
      say("Try one action for this selection. Choose an example or enter a folder or workspace member by name.");
      return;
    }
    if (!online) {
      say("Connect to review your selection.");
      return;
    }
    wait(true);
    try {
      if (intent.op === "share") {
        if (org.personal) {
          say("Use Share on one file to invite someone by email.");
          return;
        }
        const { members } = await client.members();
        const query = intent.query.toLowerCase();
        const matches = members.filter(
          (m) =>
            m.id !== viewer?.person.id &&
            !m.invited &&
            m.id.startsWith("usr_") &&
            [m.email, m.name, m.name?.split(" ")[0]].some((t) => t?.trim().toLowerCase() === query),
        );
        if (matches.length !== 1) {
          say("Use one active member’s full name or exact email. No invitations were sent.");
          return;
        }
        c.planActions(undefined);
        c.setDelivery({ kind: "share", items, member: matches[0]!.id, role: intent.role });
        return;
      }
      let proposed: Row[] = [];
      if (intent.op === "move") {
        const data = await client.files({ op: "suggestMoves", files, ...(intent.folderName ? { folderName: intent.folderName } : {}) });
        proposed = data.items.map((idea) => ({ item: items.find((i) => i.id === idea.id)!, idea, reason: idea.reason, skip: !idea.move }));
      } else if (intent.op === "classify") {
        if (!label) {
          say("Choose a workspace label to review.");
          return;
        }
        const data = await client.files({ op: "suggestLabels", files, label: label.id });
        proposed = data.items.map((classification) => ({
          item: items.find((i) => i.id === classification.id)!,
          classification,
          reason: classification.reason,
          skip: !classification.result,
        }));
        const value = chooseDefault(label);
        decide(Object.fromEntries(data.items.map((i) => [i.id, i.result?.protected || value === "set:" + i.result?.previous ? "" : value])));
      } else {
        const star = intent.op === "star";
        proposed = items.map((item) => ({
          item,
          star,
          skip: !!item.starred === star,
          reason: !!item.starred === star ? "Already set" : star ? "Add to your Starred files" : "Remove from your Starred files",
        }));
      }
      review(proposed);
      // Each relocation or classification needs a positive selection. Never
      // select all by default, especially when access to the file would change.
      choose([]);
    } catch (e) {
      say(failed(e, "Reviewing actions"));
    } finally {
      wait(false);
    }
  };
  const apply = async (row: Row): Promise<Outcome> => {
    const { item, idea, classification, star } = row;
    const id = item.id;
    if (!selected.includes(id)) return { id, ok: false, message: row.skip ? "Skipped" : "Excluded" };
    try {
      if (idea?.move) {
        const { plan, digest, count } = idea.move;
        const done = await client.driveApplyPlan({ plan, digest, count });
        if (!done.applied) return { id, ok: false, message: "Changed · Review again" };
        return { id, ok: true, message: "Moved", undo: async () => !!(await client.driveApplyPlan(done.undo)).applied };
      }
      if (classification?.result && label) {
        const choice = decisions[id];
        if (!choice) throw new Error();
        const previous = classification.result.previous;
        const base = { op: "reviewLabel" as const, id, version: item.versionId!, label: label.id };
        if (choice === "dismiss" || choice === "appeal") {
          await client.files({ ...base, previous, choice: { kind: choice } });
          return { id, ok: true, message: choice === "appeal" ? "Review requested" : "Dismissed" };
        }
        const value = choice.slice(4);
        const { at } = await client.files({ ...base, previous, choice: { kind: "apply", value } });
        return {
          id,
          ok: true,
          message: "Applied · " + value,
          undo: async () => {
            await client.files({ ...base, previous: value, choice: { kind: "undo", value: previous, at } });
            return true;
          },
        };
      }
      if (star !== undefined) {
        await client.drivePreference(id, star ? "star" : "unstar");
        return { id, ok: true, message: star ? "Starred" : "Unstarred" };
      }
      return { id, ok: false, message: "No action" };
    } catch (e) {
      return { id, ok: false, message: failed(e, "Applying") };
    }
  };
  const submit = async () => {
    if (!rows || busy || !count) return;
    wait(true);
    say("");
    try {
      const output: Outcome[] = [];
      for (const row of rows) {
        output.push(await apply(row));
        report([...output]);
      }
      c.refresh();
    } finally {
      wait(false);
    }
  };
  const undo = async () => {
    if (!results || busy) return;
    wait(true);
    const list: Outcome[] = [];
    for (const r of results) {
      if (!r.undo) {
        list.push(r);
        continue;
      }
      let ok = false;
      try {
        ok = await r.undo();
      } catch {}
      list.push({ id: r.id, message: ok ? "Undone" : "Changed · Left alone", ok });
    }
    report(list);
    wait(false);
    c.refresh();
  };
  const missingChoice = classify && selected.some((id) => !decisions[id]);
  const available = rows?.filter((r) => !r.skip).length ?? 0;
  return (
    <Modal
      open
      wide
      title={results ? "Action results" : rows ? "Review actions" : "Plan file actions"}
      onClose={close}
      footer={
        <>
          {rows && !results && (
            <Button
              disabled={busy}
              variant="ghost"
              onClick={() => {
                review(undefined);
                say("");
              }}
            >
              Back
            </Button>
          )}
          {!results && (
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
          )}
          {results ? (
            <>
              {results.some((r) => r.undo) && (
                <Button disabled={!online || busy} onClick={() => void undo()}>
                  Undo changes
                </Button>
              )}
              <Button variant="primary" disabled={busy} onClick={close}>
                Done
              </Button>
            </>
          ) : rows ? (
            <Button disabled={!online || !count || missingChoice} loading={busy} variant="primary" onClick={() => void submit()}>
              Apply {count || ""}
            </Button>
          ) : (
            <Button
              loading={busy}
              disabled={!online || !request.trim() || (classify && !label)}
              variant="primary"
              onClick={() => void preview()}
            >
              {intent?.op === "share" ? "Review sharing" : "Preview actions"}
            </Button>
          )}
        </>
      }
    >
      <div className="files-form-stack files-plan">
        {!rows ? (
          <>
            <label>
              What would you like to do with {items.length === 1 ? "this file" : items.length + " files"}?
              <input
                type="text"
                aria-label="File action"
                autoFocus
                disabled={busy}
                maxLength={320}
                value={request}
                onChange={(e) => {
                  ask(e.target.value);
                  say("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && request.trim()) {
                    e.preventDefault();
                    void preview();
                  }
                }}
                placeholder="Move these to Project plans"
              />
            </label>
            <div className="files-plan-prompts">
              {["Organize these files", "Check for sensitive data", "Star these files", ...(!org.personal ? ["Share with…"] : [])].map((t) => (
                <Button
                  key={t}
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    ask(t.replace("…", " "));
                    say("");
                    document.querySelector<HTMLInputElement>(".files-plan input")?.focus();
                  }}
                >
                  {t}
                </Button>
              ))}
            </div>
            {classify ? (
              <>
                {labels.length ? (
                  <label>
                    Label to review
                    <select value={labelId} onChange={(e) => select(e.target.value)}>
                      {labels.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p>{org.manager ? "Create a label in Files settings first." : "Ask a manager to set up workspace labels."}</p>
                )}
                <p>
                  Checks file names and up to 128 KiB of readable text for English confidentiality, identity, health, financial and credential
                  indicators. Some matches may be wrong or missing. You choose every label.
                </p>
              </>
            ) : (
              <p>
                Try “Move to Reports”, “Unstar these” or “Share with Alex as a commenter”. Files interprets one request for the selected files.
                You review each change first.
              </p>
            )}
            <details>
              <summary>Selected files · {items.length}</summary>
              <ul>
                {items.map((t) => (
                  <li key={t.id}>{t.name}</li>
                ))}
              </ul>
            </details>
            <p>Rules run within Admetos. Your request and files stay out of external AI services.</p>
          </>
        ) : (
          <>
            <div role="status" aria-live="polite">
              {results
                ? busy
                  ? "Updating files…"
                  : results.filter((r) => r.ok).length + " successful · " + results.filter((r) => !r.ok).length + " untouched or skipped"
                : count + " selected · " + (available - count) + " excluded · " + (rows.length - available) + " skipped"}
            </div>
            {!results && (
              <p>
                {classify
                  ? "Select each suggestion to apply, change or dismiss it. Workspace labels can affect access. A review request goes to managers who can edit this file."
                  : intent?.op === "move"
                    ? "Check each move. Direct shares stay with the file. A move can add or remove inherited access through its folders."
                    : "Only you see your starred files."}
              </p>
            )}
            <ul className="files-plan-list">
              {rows.map((row) => {
                const id = row.item.id;
                return (
                  <ReviewLine
                    key={id}
                    row={row}
                    picked={selected.includes(id)}
                    label={label}
                    disabled={busy || !!results}
                    choice={decisions[id] ?? ""}
                    select={(value) => decide((o) => ({ ...o, [id]: value }))}
                    pick={() => choose((ids) => (ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id]))}
                    outcome={results?.find((r) => r.id === id)}
                  />
                );
              })}
            </ul>
            {missingChoice && !results && <p>Choose a decision for each selected file.</p>}
            {results?.some((r) => r.undo) && <p>Undo is available here for moves and label changes. Later changes can prevent Undo.</p>}
          </>
        )}
        {!online && <p role="alert">Connect to continue.</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

export function ClassificationReview({ close }: { close: () => void }) {
  const [offset, page] = useState(0),
    [busy, setBusy] = useState(false),
    [error, say] = useState("");
  const client = useClient();
  const { viewer } = useShell();
  const { commands } = useOrganizer();
  const data = useResource("files:reconsider:" + offset, (c) => c.files({ op: "classificationReview", offset }), "fresh");
  const members = useResource(viewer?.workspace.personal ? "members:none" : "members", (c) =>
    viewer?.workspace.personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const requests = data.error ? undefined : data.data?.items;
  const next = data.data?.next;
  return (
    <Modal
      open
      title="Label reviews"
      onClose={close}
      footer={
        <>
          {offset > 0 && (
            <Button disabled={busy} onClick={() => page(offset - 20)}>
              Previous
            </Button>
          )}
          {next !== undefined && (
            <Button disabled={busy} onClick={() => page(next)}>
              Next
            </Button>
          )}
          <Button onClick={close}>Done</Button>
        </>
      }
    >
      <div className="files-form-stack files-plan">
        <p>Check each file before changing its label. Closing a request leaves the current label in place.</p>
        {data.error ? (
          <p role="alert">Couldn’t check review requests.</p>
        ) : !requests ? (
          <p role="status">Checking requests…</p>
        ) : requests.length === 0 ? (
          <p>No open requests on this page.</p>
        ) : (
          requests.map((r) => {
            const ref = { id: r.id, version: r.version, label: r.label, by: r.by };
            const href =
              "/files?" + new URLSearchParams({ workspace: viewer!.workspace.id, item: "urn:admetos:drive:file:" + r.id, details: "1" });
            const name = members.data?.members.find((t) => t.id === r.by)?.name ?? "A member";
            return (
              <div key={JSON.stringify(ref)} className="files-plan-row">
                <a className="files-link" href={href} target="_blank" rel="noreferrer">
                  {r.name} ↗
                </a>
                <p>
                  {name} · {new Date(r.at).toLocaleDateString()} · {r.current ? "Current version" : "File changed since request"}
                </p>
                <p>
                  {r.labelName} · {r.value ?? "Unlabeled"}
                </p>
                <div className="files-plan-prompts">
                  <Button
                    disabled={busy}
                    size="sm"
                    onClick={async () => {
                      setBusy(true);
                      say("");
                      try {
                        const result = await client.files({ op: "closeClassification", ...ref });
                        if (!result.closed) say("Already reviewed.");
                        data.reload();
                        commands.refresh();
                      } catch (e) {
                        say(failed(e, "Closing request"));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Close review
                  </Button>
                </div>
              </div>
            );
          })
        )}
        {error && <p role="alert">{error}</p>}
        <Button size="sm" disabled={busy} onClick={data.reload}>
          Refresh reviews
        </Button>
      </div>
    </Modal>
  );
}
