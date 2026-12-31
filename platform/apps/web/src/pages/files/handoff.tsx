import { useState } from "react";
import type { ExitRow, HandoffOffer, HandoffSummary } from "@admetos/contracts";
import { Button, Input, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { ClientError } from "../../client/port";
import { useShell } from "../../shell";
import { linkPath } from "./attachments";
import { failed } from "./actions/feedback";
import { displayBytes } from "./formats";
import { useOrganizer } from "./organizer";
import { SymbolIcon } from "./symbol";
import "./handoff.css";

function useMembers() {
  const { viewer } = useShell(),
    directory = useResource("members", (c) => c.members());
  const members = (directory.data?.members ?? []).filter((m) => m.id.startsWith("usr_") && !m.invited);
  return {
    id: viewer?.person.id,
    workspace: viewer?.workspace.id ?? "",
    directory,
    members,
    who: (id: string) => (viewer?.person.id === id ? "You" : (members.find((m) => m.id === id)?.name ?? id)),
  };
}
function Scope({ offer, keep }: { offer: HandoffSummary; keep: boolean }) {
  return (
    <div className="handoff-scope">
      <div>
        <strong>
          {offer.files} {offer.files === 1 ? "file" : "files"} · {offer.folders} {offer.folders === 1 ? "folder" : "folders"}
        </strong>
        <span>
          {displayBytes(offer.bytes)} in current versions · {offer.versions} versions in total
        </span>
      </div>
      <p>Moves to the new manager’s Only me location in this workspace. File history stays intact. Storage usage stays the same.</p>
      {!!offer.inherited && <p>{offer.inherited} parent grants stop applying when this item leaves its folder.</p>}
      {!!offer.direct && (
        <p>
          {offer.direct} direct grants. Other recipients keep their direct permissions. Team or workspace membership may still provide access.
        </p>
      )}
      {offer.applications + offer.invitations + offer.endLinks + offer.memory > 0 && (
        <p>
          Closes {offer.applications} connected app grants, {offer.invitations} guest invitations, {offer.endLinks} folder or write links and{" "}
          {offer.memory} memory connections.
        </p>
      )}
      {offer.links > 0 && (
        <p>
          {offer.links} public file {offer.links === 1 ? "link" : "links"} will {keep ? "remain active" : "close"}.
        </p>
      )}
    </div>
  );
}
const formerLabels = { none: "No direct access", viewer: "Viewer", editor: "Editor" };
export function OfferHandoff({ id, close, completed }: { id: string; close: () => void; completed?: () => void }) {
  const { directory, id: me, members } = useMembers();
  const { handoffs, commands } = useOrganizer(),
    client = useClient();
  const [recipient, choose] = useState(""),
    [former, retain] = useState<HandoffOffer["former"]>("none"),
    [keepLinks, keep] = useState(false);
  const [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [checked, accept] = useState(false);
  const source = useResource("files:handoff:" + id, (c) => c.files({ op: "handoffPreview", id }));
  const plan = source.error ? undefined : source.data;
  const candidates = members.filter((m) => m.id !== me && m.id !== plan?.manager),
    person = candidates.find((m) => m.id === recipient);
  const send = async () => {
    if (!plan || !person || !checked) return;
    wait(true);
    fail("");
    try {
      await client.files({ op: "offerHandoff", id, recipient, digest: plan.digest, former: plan.departure ? "none" : former, keepLinks });
      handoffs.reload();
      commands.refresh();
      commands.setStatus({ text: "Handoff sent to " + person.name + " · Review in Files inbox" });
      completed?.();
      close();
    } catch (e) {
      fail(
        e instanceof ClientError && e.code === "conflict"
          ? "The item changed or already has a pending handoff. Check your Files inbox."
          : failed(e, "Requesting the handoff"),
      );
      accept(false);
      source.reload();
    } finally {
      wait(false);
    }
  };
  return (
    <Modal
      open
      title="Hand over management"
      onClose={() => !busy && close()}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          {plan && (
            <Button variant="primary" disabled={!person || !checked} loading={busy} onClick={() => void send()}>
              Send handoff
            </Button>
          )}
        </>
      }
    >
      <div className="files-handoff">
        {plan ? (
          <>
            <strong>{plan.name}</strong>
            <label>
              New manager
              <Select
                value={recipient}
                onChange={(e) => {
                  choose(e.target.value);
                  accept(false);
                }}
              >
                <option value="">Select a workspace member</option>
                {candidates.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {m.email}
                  </option>
                ))}
              </Select>
            </label>
            {!candidates.length && <p>{directory.data ? "No other active workspace members." : "Checking membership…"}</p>}
            {!plan.departure && (
              <label>
                Keep access after acceptance
                <Select
                  value={former}
                  onChange={(e) => {
                    retain(e.target.value as HandoffOffer["former"]);
                    accept(false);
                  }}
                >
                  {Object.entries(formerLabels).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {plan.links > 0 && (
              <label className="handoff-check">
                <input
                  type="checkbox"
                  checked={keepLinks}
                  onChange={(e) => {
                    keep(e.target.checked);
                    accept(false);
                  }}
                />
                Keep public file view links active
              </label>
            )}
            <Scope offer={plan} keep={keepLinks} />
            <label className="handoff-check">
              <input type="checkbox" disabled={!person} checked={checked} onChange={(e) => accept(e.target.checked)} />
              I’ve reviewed who will have access.
            </label>
            <p>The invitation shows the item name and totals in Files. Nothing moves until the recipient accepts within seven days.</p>
          </>
        ) : source.error ? (
          <>
            <p role="alert">
              Choose a private item you manage, with up to 500 items. Finish uploads, resolve reviews and clear restricted or trashed descendants
              first.
            </p>
            <Button onClick={source.reload}>Check again</Button>
          </>
        ) : (
          <p role="status">Reviewing contents and sharing…</p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
const address = (id: string, folder: boolean, workspace: string) =>
  folder ? "/files?" + new URLSearchParams({ folder: id, space: "private", workspace }) : linkPath({ id, workspace });
export function HandoffQueue({ incomingOnly = false }: { incomingOnly?: boolean }) {
  const { handoffs, commands } = useOrganizer(),
    { who, workspace } = useMembers(),
    client = useClient();
  const [selected, review] = useState<HandoffOffer>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [offset, page] = useState(0);
  const [opened, set] = useState<HandoffOffer>();
  const other = useResource("files:handoffs:" + offset, (c) => (offset ? c.files({ op: "handoffs", offset }) : Promise.resolve(null)));
  const r = offset ? other : handoffs;
  const items = r.error ? [] : (r.data?.items ?? []).filter((i) => !incomingOnly || i.incoming);
  async function answer(entry: HandoffOffer, decision: "accept" | "decline" | "cancel") {
    wait(true);
    fail("");
    try {
      await client.files({ op: "answerHandoff", id: entry.id, decision, sender: entry.from });
      if (decision === "accept") set(entry);
      review(undefined);
      handoffs.reload();
      page(0);
      commands.refresh();
    } catch {
      fail("This offer changed, expired or is no longer eligible. Refresh or ask for a new handoff.");
    } finally {
      wait(false);
    }
  }
  if (incomingOnly && !items.length && !opened) return null;
  return (
    <section className="files-handoff handoff-list">
      {opened && (
        <p role="status">
          Handoff accepted · <a href={address(opened.target, opened.folder, workspace)}>Open {opened.name}</a>
        </p>
      )}
      {!items.length && !incomingOnly && (
        <p>{r.error ? "Couldn’t load handoffs." : r.status === "loading" ? "Checking…" : "No pending handoffs"}</p>
      )}
      {items.map((i) => (
        <article key={i.id}>
          <div>
            <strong>{i.name}</strong>
            <p>
              {i.incoming ? "From " + who(i.from) : "Sent to " + who(i.to)} · Expires {new Date(i.expires).toLocaleDateString()}
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => {
              review(i);
              fail("");
            }}
          >
            Review handoff
          </Button>
        </article>
      ))}
      {!incomingOnly && (
        <div className="files-review-tools">
          {offset > 0 && (
            <Button size="sm" onClick={() => page(Math.max(0, offset - 25))}>
              Previous handoffs
            </Button>
          )}
          {r.data?.next !== undefined && (
            <Button size="sm" onClick={() => page(r.data!.next!)}>
              More handoffs
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={r.reload}>
            Refresh handoffs
          </Button>
        </div>
      )}
      {selected && (
        <Modal
          open
          title="Review handoff"
          onClose={() => !busy && review(undefined)}
          footer={
            <>
              <Button disabled={busy} onClick={() => review(undefined)}>
                Close
              </Button>
              {selected.incoming ? (
                <>
                  <Button disabled={busy} onClick={() => void answer(selected, "decline")}>
                    Decline
                  </Button>
                  <Button loading={busy} variant="primary" onClick={() => void answer(selected, "accept")}>
                    Accept handoff
                  </Button>
                </>
              ) : (
                <Button loading={busy} onClick={() => void answer(selected, "cancel")}>
                  Cancel handoff
                </Button>
              )}
            </>
          }
        >
          <div className="files-handoff">
            <strong>{selected.name}</strong>
            <p>
              From {who(selected.from)} to {who(selected.to)} · Previous manager · {formerLabels[selected.former]}
            </p>
            <Scope offer={selected} keep={selected.keepLinks} />
            <p>Accepting gives you management of the entire selection, including prior revisions. Returning it requires a new handoff.</p>
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
    </section>
  );
}

export function ExitBoard({ close }: { close: () => void }) {
  const [offset, page] = useState(0),
    [selected, inspect] = useState<string>();
  const { who } = useMembers();
  const rows = useResource("files:exit:" + offset, (c) => c.files({ op: "exitReview", offset }));
  const current = rows.data?.items.find((i) => i.ref === selected);
  return (
    <Modal open wide title="Member and team departures" onClose={close} footer={<Button onClick={close}>Done</Button>}>
      <div className="files-handoff handoff-list">
        <p>Private files of former members stay in this workspace. Managers can arrange a handoff. Closed teams stay in a read-only archive.</p>
        {rows.error ? (
          <p role="alert">Couldn’t load departures.</p>
        ) : current ? (
          <ExitDetail row={current} back={() => inspect(undefined)} refresh={rows.reload} />
        ) : (
          <>
            {rows.data && !rows.data.items.length && <p>No departures to review.</p>}
            {rows.data?.items.map((r) => (
              <article key={r.ref}>
                <div>
                  <strong>
                    {r.kind === "member" ? "Member" : "Team"} · {r.ref}
                  </strong>
                  <p>
                    {new Date(r.at).toLocaleDateString()} · {r.files} files · {r.folders} folders · {displayBytes(r.bytes)}
                  </p>
                  <p>
                    {r.signoff ? "Reviewed by " + who(r.signoff.by) : "Needs review"}
                    {r.pending ? " · " + r.pending + " pending" : ""}
                  </p>
                </div>
                <Button size="sm" onClick={() => inspect(r.ref)}>
                  Review
                </Button>
              </article>
            ))}
            <div className="files-review-tools">
              {offset > 0 && (
                <Button size="sm" onClick={() => page(Math.max(0, offset - 25))}>
                  Previous
                </Button>
              )}
              {rows.data?.next !== undefined && (
                <Button size="sm" onClick={() => page(rows.data!.next!)}>
                  More departures
                </Button>
              )}
              <Button size="sm" onClick={rows.reload}>
                Refresh
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
function ExitDetail({ row, back, refresh }: { row: ExitRow; back: () => void; refresh: () => void }) {
  const { workspace, who } = useMembers(),
    client = useClient();
  const [offset, page] = useState(0),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [target, send] = useState<string>();
  const [checked, tick] = useState<number[]>([]),
    [note, type] = useState("");
  const { ref, kind, at } = row;
  const items = useResource("files:exit-items:" + ref + ":" + offset, (c) => c.files({ op: "exitItems", kind, ref, offset }));
  const duties = [
    "Check " + row.grants + " direct grants, " + row.links + " links and " + row.invitations + " guest invitations.",
    "Review " + row.apps + " connected app grants and " + row.trash + " items in trash.",
    kind === "team"
      ? "Confirm archive access and preserve the files you need."
      : "Review ownership of the remaining files and " + row.pending + " pending handoffs.",
  ];
  const submit = async () => {
    wait(true);
    fail("");
    try {
      await client.files({ op: "exitSignoff", kind, ref, at, note, reviewed: !row.signoff });
      refresh();
      tick([]);
      type("");
    } catch (e) {
      fail(failed(e, "Saving this review"));
    } finally {
      wait(false);
    }
  };
  return (
    <>
      <div className="files-review-tools">
        <Button size="sm" onClick={back}>
          All departures
        </Button>
        <strong>{row.ref}</strong>
      </div>
      <strong>
        {row.files} files and {row.folders} folders · {displayBytes(row.bytes)} currently in use
      </strong>
      <p>Top-level items</p>
      {items.data?.items.map((i) => (
        <article key={i.id}>
          <a href={address(i.id, i.folder, workspace)} target="_blank" rel="noopener noreferrer">
            {i.name} <SymbolIcon size={13} name="external" />
          </a>
          {kind === "member" && (
            <Button size="sm" onClick={() => send(i.id)}>
              Hand over
            </Button>
          )}
        </article>
      ))}
      {items.error && <p role="alert">Couldn’t load items.</p>}
      {offset > 0 && (
        <Button size="sm" onClick={() => page(Math.max(0, offset - 25))}>
          Previous items
        </Button>
      )}
      {items.data?.next !== undefined && (
        <Button size="sm" onClick={() => page(items.data!.next!)}>
          More items
        </Button>
      )}
      {row.signoff ? (
        <>
          <p>
            Reviewed by {who(row.signoff.by)} on {new Date(row.signoff.at).toLocaleString()}
          </p>
          <p>{row.signoff.note}</p>
        </>
      ) : (
        <>
          {duties.map((d, i) => (
            <label className="handoff-check" key={i}>
              <input
                type="checkbox"
                checked={checked.includes(i)}
                onChange={(e) => tick(e.target.checked ? [...checked, i] : checked.filter((n) => n !== i))}
              />
              {d}
            </label>
          ))}
          <label>
            Outcome for workspace managers
            <Input
              value={note}
              onChange={(e) => type(e.target.value)}
              maxLength={240}
              placeholder="Record the decision and the responsible person"
            />
          </label>
        </>
      )}
      <Button loading={busy} disabled={!row.signoff && (checked.length !== 3 || !note.trim())} onClick={() => void submit()}>
        {row.signoff ? "Reopen review" : "Mark reviewed"}
      </Button>
      {error && <p role="alert">{error}</p>}
      {target && <OfferHandoff id={target} close={() => send(undefined)} completed={refresh} />}
    </>
  );
}
