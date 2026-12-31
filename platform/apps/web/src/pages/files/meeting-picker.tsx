import { RowAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import type { FileMeetingDay, FileMeetingLookup, FileMeetingReply } from "@admetos/contracts";
import { ClientError } from "../../client/port";
import { useClient, useResource, useOnline } from "../../lib/data";
import { accountsUrl } from "../../lib/links";
import { useShell } from "../../shell";
import { Button, InputField, Modal, Select, inputCls } from "../../components/ui";
import type { Meeting } from "./calendar";

type DayList = Extract<FileMeetingReply, { kind: "meetings" }>;
type Props = { close: () => void; choose: (meeting: Meeting, review: FileMeetingLookup, day: string) => void };
function dateLabel(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}
function when(value: string) {
  return value.includes("T")
    ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : value + " · All day";
}
function calendarDay(day: string): FileMeetingDay {
  const from = new Date(day + "T00:00:00");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(from.getTime()) || dateLabel(from) !== day) throw new RangeError();
  const end = new Date(from);
  end.setDate(end.getDate() + 1);
  return { from: from.toISOString(), until: end.toISOString(), consent: "primary-calendar-day" };
}

export default function MeetingPicker({ close, choose }: Props) {
  const { viewer } = useShell(),
    client = useClient(),
    online = useOnline();
  const list = useResource("files:calendar-links:" + viewer?.workspace.id + ":" + viewer?.person.id, (c) => c.connections(), "fresh");
  const available = (list.error ? [] : (list.data ?? [])).filter(
    (c) => c.owner === "me" && c.toolkit === "googlecalendar" && c.status === "active",
  );
  const [id, select] = useState("");
  const current = id ? available.find((c) => c.id === id) : available.length === 1 ? available[0] : undefined;
  const [date, pick] = useState(() => dateLabel(new Date()));
  const [result, show] = useState<{ reply: DayList; lookup: FileMeetingLookup }>();
  const [busy, hold] = useState(false);
  const [error, fail] = useState("");
  const request = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const visible = result?.lookup.connection === current?.id ? result : undefined;
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (visible) heading.current?.focus();
  }, [visible]);
  const clear = () => {
    show(undefined);
    fail("");
  };
  async function read(ref?: string) {
    if (!current || busy || !online || request.current) return;
    const abort = new AbortController();
    request.current = abort;
    hold(true);
    fail("");
    try {
      const lookup = { connection: current.id, day: ref && visible ? { ...visible.lookup.day, pick: ref } : calendarDay(date) };
      const answer = await client.fileMeetings(lookup, abort.signal);
      if (abort.signal.aborted) return;
      if (!ref && answer.kind === "meetings") show({ reply: answer, lookup });
      else if (ref && answer.kind === "attendees" && ref === answer.meeting.ref)
        choose(
          {
            title: answer.meeting.title,
            start: when(answer.meeting.start),
            attendees: answer.attendees,
            ignored: answer.ignored,
            references: [],
          },
          lookup,
          answer.meeting.start.includes("T") ? dateLabel(new Date(answer.meeting.start)) : answer.meeting.start,
        );
      else throw new ClientError("conflict");
    } catch (e) {
      if (abort.signal.aborted) return;
      show(undefined);
      if (e instanceof ClientError && ["not_found", "forbidden"].includes(e.code)) list.reload();
      fail(
        e instanceof RangeError
          ? "Choose a valid date."
          : e instanceof ClientError && e.code === "conflict"
            ? "This meeting or calendar changed. Find meetings again before choosing."
            : "Couldn’t read this calendar. Check the connection in Accounts or choose a calendar invitation.",
      );
    } finally {
      request.current = null;
      if (!abort.signal.aborted) hold(false);
    }
  }
  const stop = () => {
    request.current?.abort();
    close();
  };
  return (
    <Modal
      open
      title="Choose a calendar meeting"
      onClose={stop}
      footer={
        <>
          <Button onClick={stop}>Cancel</Button>
          {available.length && online ? (
            <Button variant="primary" disabled={!current || !date} loading={busy} onClick={() => void read()}>
              Find meetings
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!online || list.status === "loading"}
              onClick={() => {
                clear();
                list.reload();
              }}
            >
              Refresh
            </Button>
          )}
        </>
      }
    >
      <div className="files-meeting files-form-stack" aria-busy={busy}>
        {list.status === "loading" ? (
          <p role="status">Checking your connections…</p>
        ) : available.length ? (
          <>
            <label>
              Google Calendar
              <Select
                value={current?.id ?? ""}
                disabled={busy}
                onValueChange={(nextValue) => {
                  select(nextValue);
                  clear();
                }}
              >
                {!current && <option value="">Choose your account</option>}
                {available.map((c, i) => (
                  <option key={c.id} value={c.id}>
                    {c.account || c.label + " · " + (i + 1)}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Meeting date
              <InputField
                className={inputCls}
                type="date"
                disabled={busy}
                value={date}
                onChange={(e) => {
                  pick(e.target.value);
                  clear();
                }}
              />
            </label>
            <small>
              Times use {Intl.DateTimeFormat().resolvedOptions().timeZone}. Find meetings reads one day of your primary calendar, including
              guest lists. Only your chosen meeting’s addresses will appear here. Calendar events stay unchanged.
            </small>
            {visible && (
              <div>
                <h3 ref={heading} tabIndex={-1}>
                  {visible.reply.meetings.length ? "Choose a meeting" : "No meetings with visible guests"}
                </h3>
                <ul className="files-calendar-list">
                  {visible.reply.meetings.map((m) => (
                    <li key={m.ref}>
                      <RowAction type="button" disabled={!online || busy} onClick={() => void read(m.ref)}>
                        <bdi>{m.title}</bdi>
                        <small>
                          {when(m.start)} · {m.count} {m.count === 1 ? "guest" : "guests"}
                        </small>
                      </RowAction>
                    </li>
                  ))}
                </ul>
                {visible.reply.skipped > 0 && (
                  <small>{visible.reply.skipped} skipped. Meetings without a complete guest list or eligible addresses are omitted.</small>
                )}
                {visible.reply.truncated && (
                  <p>Showing the first two pages for this day. Use an invitation for a meeting that’s missing.</p>
                )}
              </div>
            )}
          </>
        ) : (
          <p>
            {list.error
              ? "Couldn’t check your connections."
              : "Connect your own Google Calendar in Accounts, then return here and refresh."}
          </p>
        )}
        {!online && <p role="status">Reconnect to check your calendar.</p>}
        {error && <p role="alert">{error}</p>}
        {viewer && (
          <a className="files-link" href={accountsUrl(viewer.workspace, "connections")} target="_blank" rel="noreferrer">
            Manage connections in Accounts
          </a>
        )}
      </div>
    </Modal>
  );
}
