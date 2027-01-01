import { Link2 as JigLink2 } from "@orbit/core/icons";
import { RowAction, InlineAction } from "../../components/actions";
import { lazy, Suspense, useRef, useState } from "react";
import type { FileMeetingLookup, MeetingProject as Project, ProjectReplies } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { Button, Modal, Input, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import { ChooseFromFiles } from "./embedded";
import { maxAttachments, parseLink, type Attachment } from "./attachments";
import { calendarLimit, invitationPicker, readCalendar, memberFor, type Meeting } from "./calendar";
import { displayBytes, isValidName } from "./formats";
import "./projects.css";
import "./attendees.css";

const Calendar = lazy(() => import("./meeting-picker"));

const message = (e: unknown) => (e instanceof Error ? e.message.slice(0, 200) : "Couldn’t check access. Try again.");
type Person = Project["participants"][number];
type Pick = { item: DriveItem; copy: boolean; fromCalendar?: boolean };
type Preview = ProjectReplies["reviewProject"] & { project: Project };
const roles = { viewer: "Viewer", commenter: "Commenter", editor: "Editor" };
const source = (item: DriveItem) => {
  if (!item.versionId || item.trashedAt) throw Error("Select the current version in Files.");
  return { id: item.id, version: item.versionId };
};
function useAccount() {
  const { viewer } = useShell();
  const actor = { workspace: viewer?.workspace.id ?? "", person: viewer?.person.id ?? "" };
  return { actor, personal: viewer?.workspace.personal ?? true };
}
export default function MeetingProject({ close, open }: { close: () => void; open: (folder: string, personal: boolean) => void }) {
  const { personal, actor } = useAccount(),
    client = useClient();
  const directory = useResource(
    personal ? "members:none" : "members",
    (c) => (personal ? Promise.resolve({ members: [], teams: [] }) : c.members()),
    "fresh",
  );
  const [name, rename] = useState(""),
    [date, schedule] = useState(""),
    [events, loadEvents] = useState<Meeting[]>([]),
    [position, choose] = useState(0);
  const [picked, select] = useState<Pick[]>([]),
    [people, invite] = useState<Person[]>([]),
    [days, expire] = useState<Project["days"]>(7);
  const [query, search] = useState(""),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [hint, info] = useState("");
  const [chooser, show] = useState<"files" | "calendar">(),
    [plan, review] = useState<Preview>();
  const [linked, connect] = useState(false);
  const [reference, remember] = useState<FileMeetingLookup>();
  const input = useRef<HTMLInputElement>(null);
  const event = events[position];
  const members = (directory.data?.members ?? []).filter((m) => !m.invited && m.id !== actor.person && m.id.startsWith("usr_"));
  const names = new Map(members.map((m) => [m.id, m.name || m.email]));
  const matches = new Set(event?.attendees.map((email) => memberFor(members, email)?.id).filter(Boolean));
  const available = members
    .filter((m) => !people.some((p) => p.userId === m.id) && (m.name + " " + m.email).toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a, b) => Number(matches.has(b.id)) - Number(matches.has(a.id)) || a.name.localeCompare(b.name));
  const stop = () => {
    if (!busy) close();
  };
  async function chooseMeeting(next: Meeting[], index: number, lookup?: FileMeetingLookup) {
    const meeting = next[index];
    if (!meeting) return;
    wait(true);
    fail("");
    info("");
    choose(index);
    loadEvents(next);
    remember(lookup);
    invite([]);
    rename(meeting.title.replace(/[/\\]/g, "-"));
    schedule(meeting.start ?? "");
    const manual = picked.filter((f) => !f.fromCalendar),
      seen = new Set(manual.map((f) => f.item.id));
    let skipped = 0;
    for (const raw of meeting.references) {
      const link = parseLink(raw, window.location.origin, actor.workspace);
      if (!link || link.workspace !== actor.workspace) {
        skipped++;
        continue;
      }
      if (seen.has(link.id)) continue;
      if (manual.length === maxAttachments) {
        skipped++;
        continue;
      }
      try {
        const { item, external } = await client.driveFile(link.id);
        if (external || item.trashedAt || !item.versionId || (link.version && link.version !== item.versionId)) {
          skipped++;
          continue;
        }
        seen.add(item.id);
        manual.push({ item, copy: false, fromCalendar: true });
      } catch {
        skipped++;
      }
    }
    select(manual);
    if (skipped)
      info(`Skipped ${skipped} attachment${skipped === 1 ? "" : "s"} outside this workspace, unavailable, outdated or over the limit.`);
    wait(false);
  }
  async function read(bytes: () => Promise<ArrayBuffer>) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      const data = await bytes();
      if (data.byteLength > calendarLimit) throw Error("Choose a calendar invitation up to 1 MiB.");
      const list = readCalendar(new TextDecoder("utf-8", { fatal: true }).decode(data), true);
      await chooseMeeting(list, 0);
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  const readSelected = (items: Attachment[]) => {
    show(undefined);
    fail("");
    if (chooser === "calendar") {
      const file = items[0]?.item;
      if (items.length !== 1 || !file?.versionId || !file.name.toLowerCase().endsWith(".ics")) {
        fail("Choose one .ics file.");
        return;
      }
      void read(() => client.driveRead(file.id, { version: file.versionId!, limit: calendarLimit }));
      return;
    }
    select(
      items.map(({ item }) => ({
        ...picked.find((p) => p.item.id === item.id),
        item,
        copy: picked.some((p) => p.item.id === item.id && p.copy && p.item.versionId === item.versionId),
      })),
    );
  };
  async function next() {
    if (busy) return;
    wait(true);
    fail("");
    try {
      if (plan) {
        const { project, proof, expires } = plan;
        if (reference && people.length) {
          try {
            const fresh = await client.fileMeetings(reference);
            if (fresh.kind !== "attendees" || fresh.meeting.ref !== reference.day.pick) throw Error();
          } catch {
            review(undefined);
            invite([]);
            remember(undefined);
            loadEvents([]);
            fail("The guest list changed or couldn’t be verified. No folder was created. Choose the meeting again or select members directly.");
            return;
          }
        }
        const result = await client.files({ op: "createProject", project, proof, expires });
        open(result.id, personal);
        return;
      }
      const project: Project = {
        actor,
        request: crypto.randomUUID(),
        name: name.trim(),
        ...(date ? { date } : {}),
        files: picked.map((p) => ({ ...source(p.item), copy: p.copy })),
        participants: people,
        days,
      };
      review({ project, ...(await client.files({ op: "reviewProject", project })) });
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  const copies = picked.filter((p) => p.copy).length;
  return (
    <>
      <Modal
        open
        title={plan ? "Review meeting folder" : "New meeting folder"}
        onClose={stop}
        footer={
          <>
            <Button
              disabled={busy}
              onClick={() => {
                if (plan) {
                  review(undefined);
                  fail("");
                } else stop();
              }}
            >
              {plan ? "Back" : "Cancel"}
            </Button>
            <Button
              variant="primary"
              onClick={() => void next()}
              loading={busy}
              disabled={!picked.length || !isValidName(name) || !actor.person}
            >
              {plan ? "Create meeting folder" : "Review folder"}
            </Button>
          </>
        }
      >
        <div className="files-project files-form-stack">
          {plan ? (
            <>
              <h3 dir="auto">{name.trim()}</h3>
              <p>
                {personal ? "My files" : "Only me"}
                {date ? " · " + date : ""} · {copies} {copies === 1 ? "copy" : "copies"} · {picked.length - copies} live{" "}
                {picked.length - copies === 1 ? "link" : "links"}
              </p>
              {people.length ? (
                <>
                  <p>
                    These members will have access to the folder and its contents {days ? `for ${days} days` : "until you remove them"}. Each
                    will get a notice in Files.
                  </p>
                  {reference && <p>Files will check the guest list again before creating this folder.</p>}
                  <ul>
                    {people.map((p) => (
                      <li key={p.userId}>
                        <span>{names.get(p.userId)}</span>
                        <strong>{roles[p.role]}</strong>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>No invitations will be sent.</p>
              )}
              <p>Links follow the latest version. Nobody gets new access to the originals. Independent copies include only the version shown.</p>
              <ul>
                {plan.items.map((f) => (
                  <li key={f.id}>
                    <span>
                      <strong dir="auto">{f.name}</strong>
                      <small>
                        {f.copy ? "Independent copy" : "Live link"} · v{f.version} · {displayBytes(f.bytes)}
                      </small>
                      {!!people.length && !f.copy && (
                        <small data-warning={!f.missing || !!f.missing.length}>
                          {!f.missing
                            ? "You can’t check who can open the original."
                            : f.missing.length
                              ? "Can’t open this link · " + f.missing.map((u) => names.get(u)).join(", ")
                              : "Everyone selected can open this link."}
                        </small>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <fieldset disabled={busy} className="files-form-stack">
              <p>Gather files from a meeting or conversation. Choose an invitation or start with a name. Nobody is added automatically.</p>
              <div className="files-project-tools">
                <input
                  hidden
                  ref={input}
                  aria-label="Meeting invitation"
                  type="file"
                  accept=".ics,text/calendar"
                  onChange={(e) => {
                    const f = e.currentTarget.files?.[0];
                    e.currentTarget.value = "";
                    if (!f) return;
                    if (f.size > calendarLimit) {
                      fail("Choose a calendar invitation up to 1 MiB.");
                      return;
                    }
                    void read(() => f.arrayBuffer());
                  }}
                />
                <Button onClick={() => connect(true)}>Linked calendar</Button>
                <Button onClick={() => input.current?.click()}>Choose .ics</Button>
                <Button onClick={() => show("calendar")}>Calendar file in Files</Button>
              </div>
              {events.length > 1 && (
                <label>
                  Meeting
                  <Select value={position} onValueChange={(nextValue) => void chooseMeeting(events, Number(nextValue))}>
                    {events.map((m, i) => (
                      <option value={i} key={i}>
                        {m.title} {m.start}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              <div className="files-project-fields">
                <label>
                  Folder name
                  <Input autoFocus maxLength={255} value={name} onChange={(e) => rename(e.target.value)} placeholder="Design review" />
                </label>
                <label>
                  Date <span>(optional)</span>
                  <Input type="date" value={date} onChange={(e) => schedule(e.target.value)} />
                </label>
              </div>
              <div className="files-project-tools">
                <h3>
                  Files · {picked.length} of {maxAttachments}
                </h3>
                <Button onClick={() => show("files")}>Choose files</Button>
              </div>
              {hint && <p role="status">{hint}</p>}
              {picked.length > 0 && (
                <ul>
                  {picked.map((p) => (
                    <li key={p.item.id}>
                      <span dir="auto">
                        {p.item.name}
                        <small>
                          {p.item.sizeBytes !== null && displayBytes(p.item.sizeBytes)}
                          {p.fromCalendar ? " · From calendar" : ""}
                        </small>
                      </span>
                      <Select
                        aria-label={"Include " + p.item.name + " as"}
                        value={p.copy ? "copy" : "link"}
                        onValueChange={(nextValue) => select(picked.map((t) => (t === p ? { ...p, copy: nextValue === "copy" } : t)))}
                      >
                        <option value="link">Live link</option>
                        <option value="copy">Copy</option>
                      </Select>
                      <RowAction type="button" aria-label={"Remove " + p.item.name} onClick={() => select(picked.filter((t) => t !== p))}>
                        ×
                      </RowAction>
                    </li>
                  ))}
                </ul>
              )}
              <p>
                Live links keep the original permissions. Copies are available to everyone with folder access. You can add more files after
                creation.
              </p>
              {!personal && (
                <>
                  <div className="files-project-tools">
                    <h3>People · {people.length} of 12</h3>
                    <Select aria-label="Folder access ends" value={days} onValueChange={(nextValue) => expire(Number(nextValue) as Project["days"])}>
                      <option value="7">In 7 days</option>
                      <option value="30">In 30 days</option>
                      <option value="0">No expiry</option>
                    </Select>
                  </div>
                  {event && (
                    <p>
                      {matches.size} other workspace {matches.size === 1 ? "member matches" : "members match"} this invitation. Use Share later
                      for guests.
                    </p>
                  )}
                  {people.length > 0 && (
                    <ul>
                      {people.map((p) => (
                        <li key={p.userId}>
                          <span>{names.get(p.userId)}</span>
                          <Select
                            aria-label={"Role for " + names.get(p.userId)}
                            value={p.role}
                            onValueChange={(nextValue) => invite(people.map((t) => (t === p ? { ...p, role: nextValue as Person["role"] } : t)))}
                          >
                            {Object.entries(roles).map(([v, k]) => (
                              <option key={v} value={v}>
                                {k}
                              </option>
                            ))}
                          </Select>
                          <RowAction
                            type="button"
                            aria-label={"Remove " + names.get(p.userId)}
                            onClick={() => invite(people.filter((t) => t !== p))}
                          >
                            ×
                          </RowAction>
                        </li>
                      ))}
                    </ul>
                  )}
                  {directory.error ? (
                    <InlineAction className="files-link" type="button" onClick={directory.reload}>
                      Retry loading members
                    </InlineAction>
                  ) : (
                    <>
                      <Input
                        type="search"
                        aria-label="Find members"
                        placeholder="Search by name or email"
                        value={query}
                        onChange={(e) => search(e.target.value)}
                      />
                      <ul>
                        {available.slice(0, 20).map((m) => (
                          <li key={m.id}>
                            <span>
                              {m.name}
                              <small>
                                {m.email}
                                {matches.has(m.id) ? " · Attendee" : ""}
                              </small>
                            </span>
                            <Button
                              disabled={people.length >= 12}
                              aria-label={"Add " + m.name}
                              onClick={() => {
                                invite([...people, { userId: m.id, role: "viewer" }]);
                                search("");
                              }}
                            >
                              Add
                            </Button>
                          </li>
                        ))}
                      </ul>
                      {query && !available.length && <p>No matching members left.</p>}
                    </>
                  )}
                </>
              )}
            </fieldset>
          )}
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">Checking files and access…</p>}
        </div>
      </Modal>
      {linked && (
        <Suspense fallback={<p role="status">Opening calendar…</p>}>
          <Calendar close={() => connect(false)} choose={(meeting, lookup, day) => {
            connect(false);
            void chooseMeeting([{ ...meeting, start: day }], 0, lookup);
          }} />
        </Suspense>
      )}
      {chooser && (
        <ChooseFromFiles
          {...(chooser === "calendar" ? invitationPicker : {})}
          action={chooser === "calendar" ? "Read" : "Include"}
          picked={chooser === "calendar" ? [] : picked.map((p) => ({ item: p.item, pin: false }))}
          onClose={() => show(undefined)}
          onChoose={readSelected}
        />
      )}
    </>
  );
}

export function MeetingLinks({ folder, tick, open }: { folder: string; tick: number; open: (item: DriveItem, order: DriveItem[]) => void }) {
  const { actor } = useAccount(),
    client = useClient();
  const resource = useResource(`files:project:${folder}:${tick}`, (c) => c.files({ op: "projectLinks", folder }), "fresh");
  const [pick, show] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [status, inform] = useState("");
  const data = resource.data;
  async function act(fn: () => Promise<string | undefined>) {
    if (busy) return;
    wait(true);
    inform("");
    fail("");
    try {
      const msg = await fn();
      if (msg !== undefined) {
        inform(msg);
        resource.reload();
      }
    } catch (e) {
      fail(message(e));
      resource.reload();
    } finally {
      wait(false);
    }
  }
  if (resource.error) return <Button onClick={resource.reload}>Reload meeting files</Button>;
  if (!data) return null;
  return (
    <section className="files-project files-project-links" aria-label="Meeting files">
      <div className="files-project-tools">
        <h3>Meeting files{data.date ? " · " + data.date : ""}</h3>
        {data.editable && (
          <Button onClick={() => show(true)} disabled={busy || data.items.length >= 100}>
            Add links
          </Button>
        )}
      </div>
      <p>Links open the latest version with your existing access. Copies and uploads appear in the folder below.</p>
      {data.items.length > 0 && (
        <div className="files-project-gallery">
          {data.items.map(({ link, file }) => (
            <div key={link}>
              {file ? (
                <RowAction
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const { item } = await client.driveFile(file.id);
                      if (item.trashedAt) throw Error("This file is in the trash.");
                      open(item, [item]);
                      return undefined;
                    })
                  }
                >
                  <JigLink2 aria-hidden />
                  <span>
                    <strong dir="auto">{file.name}</strong>
                    <small>
                      {displayBytes(file.bytes)}
                      {file.changed ? " · Updated since added" : ""}
                    </small>
                  </span>
                </RowAction>
              ) : (
                <span>
                  <strong>Link unavailable</strong>
                  <small>Access may be required.</small>
                </span>
              )}
              {data.editable && (
                <RowAction
                  type="button"
                  aria-label={"Remove link to " + (file?.name ?? "unavailable file")}
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await client.files({ op: "removeProjectLink", actor, folder, link });
                      return "Link removed. The original is unchanged.";
                    })
                  }
                >
                  ×
                </RowAction>
              )}
            </div>
          ))}
        </div>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      {pick && (
        <ChooseFromFiles
          action="Link"
          picked={[]}
          onClose={() => show(false)}
          onChoose={(selected) => {
            show(false);
            void act(async () => {
              const files = selected.filter((a) => !data.items.some((t) => t.file?.id === a.item.id)).map((a) => source(a.item));
              if (!files.length) return "Those files are already linked.";
              if (data.items.length + files.length > 100) throw Error("Choose fewer files. A meeting folder holds up to 100 links.");
              const { count } = await client.files({ op: "addProjectLinks", folder, actor, files });
              return `Added ${count} ${count === 1 ? "link" : "links"}. Original access is unchanged.`;
            });
          }}
        />
      )}
    </section>
  );
}
