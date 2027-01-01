import { X as JigX } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import type { DriveRole, SharePeopleReplies, SharePeopleCommand, SharePersonResult } from "@admetos/contracts";
import type { DriveItem, Member, Team } from "../../client/types";
import { ClientError } from "../../client/port";
import { Avatar, Button, CheckField, Modal, Select, Textarea } from "../../components/ui";
import { useClient } from "../../lib/data";
import { useShell } from "../../lib/shell-context";
import { PersonPicker } from "./people";
import { ExpiryField, useExpiry } from "./expiry-field";
import { formatGrantTime, roleNames } from "./access-time";
import { eligibleMembers, resolveAddresses, samePeople, type ChosenMember } from "./share-selection";
import "./share-people.css";

type Props = {
  item: DriveItem;
  directory: { members: Member[]; teams: Team[] };
  initial: { who: string; role: DriveRole; expires: string | null; notify: boolean; message: string };
  close: (shared: boolean) => void;
  refresh: () => void;
};
type Result = SharePeopleReplies["sharePeople"];
const title = (m: Member) => m.name || m.email;
const countLabel = (n: number) => (n === 1 ? "1 person" : n + " people");
const options = (["viewer", "commenter", "editor"] as const).map((value) => (
  <option key={value} value={value}>
    {roleNames[value]}
  </option>
));
function decision(r: SharePersonResult, saved: boolean) {
  switch (r.decision) {
    case "direct":
      return "Existing grant kept. Use Change in the sharing dialog to edit it.";
    case "existing":
      return "Already has this access or more.";
    case "ceiling":
      return "The library role limits access.";
    case "share":
      return saved ? "New access granted." : "New grant";
  }
}
export default function SharePeople({ item, directory, initial, close, refresh }: Props) {
  const client = useClient();
  const { viewer } = useShell();
  const me = viewer?.person.id;
  const roster = eligibleMembers(directory.members, me);
  const [chosen, pick] = useState<ChosenMember[]>(() => {
    const member = roster.find((m) => m.id === initial.who);
    return member ? [{ member, role: initial.role }] : [];
  });
  const [role, setRole] = useState(initial.role);
  const [find, search] = useState("");
  const [notify, sendNote] = useState(initial.notify),
    [message, write] = useState(initial.message);
  const [review, setReview] = useState<Result>();
  const [error, report] = useState("");
  const [busy, wait] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const intro = useRef<HTMLParagraphElement>(null);
  const running = useRef(false);
  const expiry = useExpiry(initial.expires);
  const saved = review?.status === "granted";
  const remaining = roster.filter((m) => !chosen.some((c) => c.member.id === m.id));
  const matches = samePeople(roster, chosen);
  const count = review?.recipients.filter((r) => r.decision === "share").length ?? 0;
  const [expired, expiredReview] = useState<Result>();
  const validUntil = review?.status === "review" && count > 0 ? review.confirm.expires : undefined;
  const timedOut = validUntil !== undefined && (review === expired || validUntil <= Date.now());
  const complete = !!chosen.length && !expiry.error && matches && !find.trim() && !timedOut;
  useEffect(() => {
    if (validUntil === undefined) return;
    const timer = window.setTimeout(() => expiredReview(review), Math.max(0, validUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [validUntil, review]);
  const done = () => {
    if (!running.current) close(saved);
  };
  const change = (rows: ChosenMember[]) => {
    report("");
    pick(rows);
    setReview(undefined);
  };
  useEffect(() => {
    const dialog = viewport.current?.closest("dialog");
    const prevent = (e: Event) => {
      if (running.current) e.preventDefault();
    };
    dialog?.addEventListener("cancel", prevent);
    return () => dialog?.removeEventListener("cancel", prevent);
  }, []);
  useEffect(() => {
    if (review) {
      viewport.current?.scrollTo(0, 0);
      intro.current?.focus({ preventScroll: true });
    }
  }, [review]);
  const attempt = async () => {
    if (running.current || saved || !complete) return;
    running.current = true;
    wait(true);
    report("");
    let submitting = false;
    try {
      // Never accept a name or email match that now resolves differently.
      // The Web Worker looks up those user IDs independently for each call.
      const live = await client.members();
      if (!samePeople(eligibleMembers(live.members, me), chosen)) {
        setReview(undefined);
        refresh();
        report("The directory changed. Remove the affected people and select them again.");
        return;
      }
      const command: SharePeopleCommand = {
        op: "sharePeople",
        id: item.id,
        recipients: chosen.map((c) => ({ userId: c.member.id, role: c.role })),
        ...(notify ? { message: message.trim() } : {}),
        ...(expiry.value ? { expiresAt: expiry.value } : {}),
        ...(review ? { confirm: review.confirm } : {}),
      };
      submitting = !!review;
      const next = await client.files(command);
      setReview(next);
      if (next.status !== "review") refresh();
    } catch (e) {
      setReview(undefined);
      refresh();
      if (e instanceof ClientError && ["not_found", "forbidden", "conflict", "invalid"].includes(e.code))
        report("Nothing was shared. The item, permissions or recipients may have changed. Check the details and review again.");
      else
        report(
          submitting
            ? "Couldn’t confirm sharing. Check existing access before trying again."
            : "Couldn’t check access. Try again when connected.",
        );
    } finally {
      running.current = false;
      wait(false);
    }
  };
  const prefix = review ? (saved ? "Access updated" : "Review access") : "Share with people";
  return (
    <Modal
      open
      wide
      onClose={done}
      title={prefix}
      footer={
        <>
          <Button
            disabled={busy}
            onClick={() => {
              if (review && !saved) {
                setReview(undefined);
                report("");
              } else done();
            }}
          >
            {saved ? "Done" : review ? "Back" : "Cancel"}
          </Button>
          {!saved && (!review || count > 0) && (
            <Button variant="primary" disabled={!complete || busy} onClick={() => void attempt()}>
              {busy ? (review ? "Sharing…" : "Checking…") : review ? "Share with " + countLabel(count) : "Review access"}
            </Button>
          )}
          {review && !count && <Button onClick={done}>Done</Button>}
        </>
      }
    >
      <div className="files-share files-form-stack files-many" ref={viewport} aria-busy={busy}>
        <div>
          <p className="files-many-intro" ref={intro} tabIndex={-1}>
            <strong dir="auto">{review?.name ?? item.name}</strong>
            {review?.version ? " · Version " + review.version : ""}
          </p>
          <p>
            {item.kind === "folder"
              ? "Folder and contents, including future files. Limited subfolders keep their own rules."
              : "Access follows this file and future versions."}
          </p>
        </div>
        {!review && (
          <div
            className="files-many-input"
            inert={busy}
            onPaste={(e) => {
              if (!(e.target instanceof HTMLInputElement) || e.target.getAttribute("role") !== "combobox") return;
              const raw = e.clipboardData.getData("text/plain").trim();
              if (!/[,;\n\r]/.test(raw)) return;
              e.preventDefault();
              const result = resolveAddresses(raw, roster, chosen);
              if (result.found) {
                change([...chosen, ...result.found.map((member) => ({ member, role }))]);
                search("");
              } else report(result.error);
            }}
          >
            {chosen.length < 8 && remaining.length > 0 ? (
              <>
                <p>Search workspace members or paste up to eight emails separated by commas.</p>
                <PersonPicker
                  directory={{ members: remaining, teams: directory.teams }}
                  who=""
                  addMore
                  find={find}
                  setFind={(value) => {
                    report("");
                    search(value);
                  }}
                  omit={chosen.map((c) => c.member.id)}
                  pick={(id) => {
                    const member = remaining.find((m) => m.id === id);
                    if (member) change([...chosen, { member, role }]);
                  }}
                />
                {find.trim() && !!chosen.length && <p>Select a result or clear the search to review access.</p>}
              </>
            ) : (
              <p>{chosen.length >= 8 ? "Eight people selected." : "All available members are selected."}</p>
            )}
          </div>
        )}
        {!busy && !!review && !saved && (timedOut || expiry.error) && (
          <p role="alert">
            {expiry.error
              ? "The access end time has passed. Go back and choose a new time."
              : "This review has expired. Go back and review access again."}
          </p>
        )}
        {!saved && !matches && <p role="alert">Member details changed. Go back and select those people again.</p>}
        {!!chosen.length && (
          <section className="files-many-list" aria-label="Selected people" inert={busy}>
            <div className="files-many-count">
              <strong role="status">
                {review
                  ? count
                    ? saved
                      ? "Shared with " + countLabel(count)
                      : countLabel(count) + " will gain access"
                    : "No new grants needed"
                  : countLabel(chosen.length) + " selected"}
              </strong>
              {!review && chosen.length > 1 && (
                <Select
                  aria-label="Access for everyone selected"
                  value={chosen.every((c) => c.role === chosen[0]!.role) ? chosen[0]!.role : ""}
                  onValueChange={(nextValue) => {
                    const next = nextValue as DriveRole;
                    setRole(next);
                    change(chosen.map((c) => ({ ...c, role: next })));
                  }}
                >
                  <option disabled value="">
                    Mixed access
                  </option>
                  {options}
                </Select>
              )}
            </div>
            <ul>
              {chosen.map(({ member: m, role: level }) => {
                const entry = review?.recipients.find((r) => r.userId === m.id);
                return (
                  <li key={m.id} data-changed={entry?.decision === "share"}>
                    <div className="files-many-name">
                      <Avatar actor={{ type: "user", id: m.id, name: title(m) }} size={33} />
                      <div>
                        <strong dir="auto">{title(m)}</strong>
                        {m.name && m.email && <small dir="auto">{m.email}</small>}
                      </div>
                    </div>
                    {entry ? (
                      <div className="files-many-rights">
                        <strong>
                          {entry.decision === "share" ? roleNames[entry.current] + " → " + roleNames[entry.role] : roleNames[entry.current]}
                        </strong>
                        <small>{decision(entry, saved)}</small>
                      </div>
                    ) : (
                      <div className="files-many-controls">
                        <Select
                          aria-label={"Access for " + title(m)}
                          value={level}
                          onValueChange={(nextValue) =>
                            change(chosen.map((c) => (c.member.id === m.id ? { ...c, role: nextValue as DriveRole } : c)))}
                        >
                          {options}
                        </Select>
                        <RowAction
                          type="button"
                          aria-label={"Remove " + title(m)}
                          onClick={() => change(chosen.filter((c) => c.member.id !== m.id))}
                        >
                          <JigX aria-hidden size={15} />
                        </RowAction>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {!review ? (
          <div className="files-many-settings" inert={busy}>
            <ExpiryField state={expiry} />
            <CheckField checked={notify} onChange={(e) => sendNote(e.target.checked)} label="Notify new recipients in their Files inbox" />
            {notify && (
              <label>
                Message (optional)
                <Textarea rows={2} maxLength={500} value={message} onChange={(e) => write(e.target.value)} />
              </label>
            )}
          </div>
        ) : (
          count > 0 && (
            <div className="files-many-summary">
              <p>{expiry.value ? "New access ends " + formatGrantTime(expiry.value) : "New access has no expiration."}</p>
              <p>
                {notify
                  ? saved
                    ? "Notified new recipients in Files."
                    : "New recipients will receive an inbox notice in Files."
                  : "No notifications."}
              </p>
              {notify && !!message.trim() && <blockquote dir="auto">{message.trim()}</blockquote>}
            </div>
          )
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
