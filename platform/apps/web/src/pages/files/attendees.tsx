import { lazy, Suspense, useRef, useState } from "react";
import type { DriveRole, FileMeetingLookup } from "@admetos/contracts";
import type { DriveItem, DriveShareView } from "../../client/types";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import { Modal, inputCls, Button } from "../../components/ui";
import { useOrganizer } from "./organization";
import { AccessLine } from "./access";
import { calendarLimit, invitationPicker, memberFor, readCalendar, type Meeting } from "./calendar";
import { personCard } from "./people";
import "./attendees.css";

const Calendar = lazy(() => import("./meeting-picker"));
const Choose = lazy(() => import("./embedded").then((m) => ({ default: m.ChooseFromFiles })));
const roles = { viewer: "Viewer", commenter: "Commenter", editor: "Editor" } as const;
type Recipient = { email: string; user?: string; role: DriveRole };
type Outcome = Recipient & { id?: string; error?: string; revoked?: boolean };
type Props = {
  item: DriveItem;
  shares: DriveShareView[];
  internalOnly: boolean;
  canInvite: boolean;
  close: () => void;
  refresh: () => void;
  guests?: Meeting;
  title?: string;
  onDone?: (changed: number) => void;
};
const message = (e: unknown) => (e instanceof Error && e.message ? e.message.slice(0, 180) : "Could not read this invitation.");
const cleanText = (raw: ArrayBuffer) => {
  try {
    return readCalendar(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch (e) {
    throw e instanceof TypeError ? new Error("Choose a calendar invitation saved in UTF-8.") : e;
  }
};
export default function Attendees({ item, shares, internalOnly, canInvite, close, refresh, guests, title, onDone }: Props) {
  const { viewer } = useShell(),
    { personal, inbox, policy } = useOrganizer(),
    client = useClient();
  const org = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const invitations = useResource("files:meeting-invites:" + item.id, (c) =>
    canInvite && !internalOnly ? c.files({ op: "invitations", id: item.id }) : Promise.resolve([]),
  );
  const [events, change] = useState<Meeting[]>(guests ? [guests] : []),
    [position, choose] = useState(0);
  const [error, setError] = useState(""),
    [picking, show] = useState(false),
    [busy, wait] = useState(false),
    [days, expire] = useState("7");
  const [linked, connect] = useState(false),
    [reference, remember] = useState<FileMeetingLookup>();
  const [selected, set] = useState<Recipient[]>([]),
    [confirm, review] = useState(false),
    [note, write] = useState(""),
    [filter, search] = useState("");
  const [results, finish] = useState<Outcome[]>([]);
  const field = useRef<HTMLInputElement>(null);
  const event = events[position];
  const directory = org.data?.members ?? [];
  const external = !!canInvite && !internalOnly && policy.data?.external && inbox.data?.verified && !invitations.error && invitations.data;
  const success = results.filter((r) => r.id && !r.revoked);
  const stop = () => {
    if (!busy) {
      onDone?.(success.length);
      close();
    }
  };
  const reset = (n: number) => {
    set([]);
    search("");
    choose(n);
    setError("");
    review(false);
  };
  async function load(read: () => Promise<ArrayBuffer>) {
    wait(true);
    show(false);
    setError("");
    try {
      const parsed = cleanText(await read());
      reset(0);
      remember(undefined);
      change(parsed);
    } catch (e) {
      setError(message(e));
    } finally {
      wait(false);
    }
  }
  function candidates(email: string) {
    const m = memberFor(directory, email);
    const existing = m
      ? shares.find((s) => s.kind === "person" && s.ref === m.id)
      : invitations.data?.find((i) => i.email === email && ["accepted", "pending"].includes(i.state));
    const blocked =
      viewer?.person.email?.toLowerCase() === email || (m?.id && m.id === viewer?.person.id)
        ? "You"
        : existing
          ? "Already shared · " + existing.role
          : !m && !external
            ? "External invitations unavailable"
            : undefined;
    return { m, blocked };
  }
  const toggled = (email: string, r?: Recipient) => {
    set((current) => (r ? current.map((n) => (n.email === email ? r : n)) : current.filter((n) => n.email !== email)));
  };
  const confirmable =
    !!org.data &&
    !org.error &&
    !!selected.length &&
    selected.every((r) => {
      const { m, blocked } = candidates(r.email);
      return !blocked && m?.id === r.user && (!(!m && r.role === "editor") || policy.data?.externalEdits);
    });
  async function send() {
    if (busy || !confirm || !confirmable) return;
    wait(true);
    setError("");
    const out: Outcome[] = [];
    try {
      const roster = personal ? [] : (await client.members()).members;
      // A rename, membership change or a new direct share while the review was
      // open must not silently redirect a grant or escalate an old one.
      const current = item.kind === "folder" ? await client.driveFolderShares(item.id) : (await client.driveFile(item.id)).shares;
      if (reference) {
        try {
          const fresh = await client.fileMeetings(reference);
          if (
            fresh.kind !== "attendees" ||
            fresh.meeting.ref !== reference.day.pick ||
            !selected.every((r) => fresh.attendees.includes(r.email))
          )
            throw new Error();
        } catch {
          reset(0);
          change([]);
          remember(undefined);
          setError("The calendar or guest list changed or couldn’t be verified. No access was granted. Choose the meeting again.");
          return;
        }
      }
      const expiresAt = new Date(Date.now() + Number(days) * 86400000).toISOString();
      for (const row of selected) {
        const m = memberFor(roster, row.email);
        if (m?.id !== row.user || (m && current.some((s) => s.kind === "person" && s.ref === m.id))) {
          out.push({ ...row, error: "Membership or access changed. Review again." });
          continue;
        }
        try {
          const id = row.user
            ? (await client.driveShare(item.id, { kind: "person", id: row.user }, row.role, { expiresAt, message: note.trim() })).share.id
            : (await client.files({ op: "invite", id: item.id, role: row.role, email: row.email, expiresAt, note: note.trim() })).id;
          out.push({ ...row, id });
        } catch {
          out.push({ ...row, error: "Could not confirm. Check sharing before retrying." });
        }
      }
      finish(out);
      refresh();
      inbox.reload();
      invitations.reload();
    } catch {
      setError("Couldn’t confirm the directory and current sharing. No invitations were started.");
    } finally {
      wait(false);
    }
  }
  async function revoke(row: Outcome) {
    if (!row.id || busy || row.revoked) return;
    wait(true);
    setError("");
    try {
      if (row.user) await client.driveUnshare(row.id);
      else await client.files({ op: "inviteDecision", id: row.id, action: "revoke" });
      finish((current) => current.map((r) => (r.id === row.id ? { ...r, revoked: true } : r)));
      refresh();
      inbox.reload();
      invitations.reload();
    } catch {
      setError("Check current access in the sharing panel. Revocation could not be confirmed.");
    } finally {
      wait(false);
    }
  }
  const visible =
    event?.attendees.filter(
      (email) =>
        email.includes(filter.trim().toLowerCase()) ||
        memberFor(directory, email)?.name.toLowerCase().includes(filter.trim().toLowerCase()),
    ) ?? [];
  const summary = selected.filter((r) => !r.user).length;
  return (
    <>
      <Modal
        open
        onClose={stop}
        title={title ?? "Meeting attendees"}
        footer={
          <>
            <Button disabled={busy} onClick={confirm && !results.length ? () => review(false) : stop}>
              {results.length ? "Done" : confirm ? "Back" : "Cancel"}
            </Button>
            {!results.length &&
              event &&
              (confirm ? (
                <Button variant="primary" disabled={busy || !confirmable} onClick={() => void send()}>
                  Share with {selected.length}
                </Button>
              ) : (
                <Button variant="primary" disabled={busy || !confirmable} onClick={() => review(true)}>
                  Review access{selected.length ? " (" + selected.length + ")" : ""}
                </Button>
              ))}
          </>
        }
      >
        <div className="files-meeting files-form-stack" aria-busy={busy}>
          <p>
            <strong>{item.name}</strong> · {item.kind === "folder" ? "Folder and contents" : "Current file and future versions"}
          </p>
          {!results.length && !confirm && !guests && (
            <>
              <p>
                Choose a meeting or import an invitation. Files checks addresses against the workspace directory. Nobody is selected
                automatically.
              </p>
              <div className="files-meeting-tools">
                <input
                  type="file"
                  aria-label="Calendar invitation"
                  ref={field}
                  hidden
                  accept=".ics,text/calendar"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    if (file.size > calendarLimit) {
                      setError("Choose an invitation up to 1 MiB.");
                      return;
                    }
                    void load(() => file.arrayBuffer());
                  }}
                />
                <Button disabled={busy} onClick={() => connect(true)}>
                  Linked calendar
                </Button>
                <Button disabled={busy} onClick={() => field.current?.click()}>
                  Choose .ics
                </Button>
                <Button disabled={busy} onClick={() => show(true)}>
                  From Files
                </Button>
              </div>
            </>
          )}
          {event && !results.length && !confirm && (
            <>
              {events.length > 1 ? (
                <label>
                  Meeting
                  <select className={inputCls} value={position} onChange={(e) => reset(Number(e.target.value))}>
                    {events.map((v, i) => (
                      <option value={i} key={i}>
                        {v.title} {v.start}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <h3>
                  {event.title} {event.start}
                </h3>
              )}
              <p>
                {event.attendees.length} addresses{event.ignored ? " · " + event.ignored + " skipped" : ""} · Choose up to 20 people. Verify
                each email address before sharing.
              </p>
              {event.attendees.length > 8 && (
                <input
                  type="search"
                  className={inputCls}
                  placeholder="Find attendees"
                  aria-label="Find attendees"
                  value={filter}
                  onChange={(e) => search(e.target.value)}
                />
              )}
              {!org.data || org.error ? (
                <p role="status">{org.error ? "Couldn’t verify the workspace directory." : "Checking directory…"}</p>
              ) : (
                <ul>
                  {visible.slice(0, 100).map((email) => {
                    const { m, blocked } = candidates(email);
                    const r = selected.find((v) => v.email === email);
                    return (
                      <li key={email} data-outside={!m}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={"Select " + email}
                            checked={!!r}
                            disabled={!!blocked || (!r && selected.length >= 20)}
                            onChange={(e) =>
                              e.target.checked ? set((current) => [...current, { email, user: m?.id, role: "viewer" }]) : toggled(email)
                            }
                          />
                          <span>
                            <bdi>{m?.name || email}</bdi>
                            <small>
                              {m ? personCard(m, org.data?.teams ?? []) : "Outside the verified directory"}
                              {blocked ? " · " + blocked : ""}
                            </small>
                          </span>
                        </label>
                        {r && (
                          <select
                            className={inputCls}
                            aria-label={"Role for " + email}
                            value={r.role}
                            onChange={(e) => toggled(email, { ...r, role: e.target.value as DriveRole })}
                          >
                            {Object.entries(roles)
                              .filter(([role]) => role !== "editor" || m || policy.data?.externalEdits)
                              .map(([role, name]) => (
                                <option key={role} value={role}>
                                  {name}
                                </option>
                              ))}
                          </select>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {visible.length > 100 && <p>Showing the first 100. Filter by name or email to see more.</p>}
              <label>
                Access duration
                <select className={inputCls} value={days} onChange={(e) => expire(e.target.value)}>
                  {[1, 7, 30, 90].map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? "day" : "days"}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Message for each person
                <textarea rows={2} value={note} className={inputCls} maxLength={500} onChange={(e) => write(e.target.value)} />
              </label>
            </>
          )}
          {!!results.length ? (
            <>
              <h3 role="status">
                {success.length} active of {results.length} requested
              </h3>
              <ul>
                {results.map((r) => (
                  <li key={r.email}>
                    <span>
                      {r.email}
                      <small>{r.revoked ? "Revoked" : (r.error ?? (r.user ? "Shared" : "Invitation pending"))}</small>
                    </span>
                    {r.id && !r.revoked && (
                      <Button disabled={busy} size="sm" onClick={() => void revoke(r)}>
                        Revoke
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              <p>Revoking ends this grant only. An existing notification or a copy already saved may remain.</p>
            </>
          ) : (
            confirm && (
              <>
                <h3>
                  Review {selected.length} {selected.length === 1 ? "recipient" : "recipients"} · {days} {days === "1" ? "day" : "days"}
                </h3>
                <p>Each recipient gets a separate notice in their Files inbox. Folder or workspace access may last longer.</p>
                {reference && (
                  <p>
                    Files will check the guest list for <bdi>{event?.title}</bdi> again before sharing.
                  </p>
                )}
                {!!summary && (
                  <p className="files-notice">
                    {summary} outside the directory. An invitation requires acceptance by the matching verified Admetos account.
                  </p>
                )}
                <ul>
                  {selected.map((r) => (
                    <li key={r.email} data-outside={!r.user}>
                      <div>
                        <bdi>{r.email}</bdi>
                        <small>
                          {roles[r.role]} · {r.user ? "Workspace member" : "External invitation"}
                        </small>
                        {r.user && <AccessLine id={item.id} user={r.user} proposed={r.role} />}
                      </div>
                    </li>
                  ))}
                </ul>
                {note.trim() && <blockquote>{note}</blockquote>}
                {!confirmable && <p role="alert">Membership or sharing settings changed. Go back to review.</p>}
              </>
            )
          )}
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">Checking access…</p>}
        </div>
      </Modal>
      {linked && (
        <Suspense fallback={<p role="status">Opening calendar…</p>}>
          <Calendar
            close={() => connect(false)}
            choose={(meeting, lookup) => {
              reset(0);
              remember(lookup);
              change([meeting]);
              connect(false);
            }}
          />
        </Suspense>
      )}
      {picking && (
        <Suspense fallback={null}>
          <Choose
            {...invitationPicker}
            picked={[]}
            action="Read"
            onClose={() => show(false)}
            onChoose={(items) => {
              const d = items[0]?.item;
              if (!d || items.length !== 1 || !d.name.toLowerCase().endsWith(".ics") || !d.versionId) {
                show(false);
                setError("Choose one .ics file.");
                return;
              }
              void load(() => client.driveRead(d.id, { version: d.versionId, limit: calendarLimit }));
            }}
          />
        </Suspense>
      )}
    </>
  );
}
