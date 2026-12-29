import { CapacityLink } from "./storage-requests";
import type { DriveUsageView } from "../../client/types";
import { ExpiryField, useExpiry } from "./expiry-field";
import { formatGrantTime } from "./access-time";
import { useSearchParams } from "react-router";
import { InvitationSafety, SpamList } from "./spam";
import { Decision, RoleChoice, type Job } from "./access-decision";
import { CommentAlerts, useCommentAlerts } from "./activity";
import { useEffect, useRef, useState } from "react";
import type { DriveRole, FilesInvite, FilesPolicy, SharedTarget } from "@admetos/contracts";
import { Button, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { failed } from "./actions";
import { useOrganizer } from "./organization";
import { DigestOptions } from "./digest-options";
import { FileAssignments } from "./work-items";
import { HandoffQueue } from "./handoff";
import {RecordQueue} from "./record-queue";
import { ApprovalQueue } from "./approval-queue";
import { SymbolIcon } from "./symbol";

const names = { viewer: "Can view", commenter: "Can comment", editor: "Can edit" };
const day = 86400000;
const expires = (days: number) => new Date(Date.now() + day * days - 1000).toISOString();
const dated = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const issuerHint = "Sign in again with a verified Admetos email to use account invitations.";

export function InviteAccounts({
  item,
  folder,
  refresh,
  paused,
}: {
  paused?: boolean;
  item: string;
  folder: boolean;
  refresh: () => void;
}) {
  const { inbox, policy, manager } = useOrganizer();
  const grants = useResource("files:invitations:" + item, (c) => c.files({ op: "invitations", id: item }));
  const settings = policy.data;
  const client = useClient();
  const [email, address] = useState(""),
    [note, message] = useState(""),
    [role, level] = useState<DriveRole>("viewer");
  const [codes, toggleCodes] = useState(false);
  const canVisit = !!settings?.visitorCodes && !folder && role === "viewer";
  const visitor = canVisit && codes;
  const [initial] = useState(() => expires(7));
  const until = useExpiry(initial);
  const [confirm, set] = useState(false);
  const [success, sent] = useState(""),
    [warning, report] = useState("");
  const [busy, wait] = useState(false);
  const reload = () => {
    inbox.reload();
    grants.reload();
    refresh();
  };
  const submit = async () => {
    report("");
    sent("");
    if (until.error) {
      report(until.error);
      set(false);
      return;
    }
    const time = Date.parse(until.value ?? "");
    if (!Number.isFinite(time) || time <= Date.now() || time > Date.now() + day * 90) {
      report("Choose an expiry within the next 90 days.");
      return;
    }
    if (!confirm) {
      set(true);
      return;
    }
    try {
      wait(true);
      const saved = await client.files({
        op: "invite",
        email: email.trim(),
        role,
        note,
        id: item,
        expiresAt: new Date(time).toISOString(),
        ...(visitor ? { visitor: true as const } : {}),
      });
      sent(
        "Invitation saved for " +
          email.trim() +
          (saved.visitor ? ". Copy the guest link below and send it to them." : ". It appears in the matching account’s Files inbox."),
      );
      toggleCodes(false);
      address("");
      level("viewer");
      message("");
      set(false);
      reload();
    } catch (err) {
      report(failed(err, "Inviting this account"));
    } finally {
      wait(false);
    }
  };
  const enabled = !grants.error && settings?.external && inbox.data?.verified;
  return (
    <div className="files-form-stack">
      {paused ? (
        <p role="status">Workspace rules prevent new invitations. Existing invitations can still be revoked.</p>
      ) : !enabled ? (
        <p role="status">
          {grants.error
            ? "Only someone who manages this item can invite another account."
            : settings?.external === false
              ? "External sharing is turned off for this workspace."
              : inbox.data && !inbox.data.verified
                ? issuerHint
                : "Checking sharing permissions…"}
        </p>
      ) : (
        <form
          className="files-form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {!confirm ? (
            <>
              <label>
                {visitor ? "Invited email address" : "Admetos account email"}
                <input
                  autoFocus
                  aria-label={visitor ? "Invited email address" : "Admetos account email"}
                  type="email"
                  required
                  maxLength={254}
                  value={email}
                  autoComplete="off"
                  onChange={(e) => address(e.target.value)}
                  placeholder="person@example.com"
                />
              </label>
              <div className="files-invite-fields">
                <RoleChoice role={role} set={level} edit={settings.externalEdits} />
                <ExpiryField label="Invitation expiry" state={until} required />
              </div>
              {canVisit && (
                <label>
                  <input type="checkbox" checked={codes} onChange={(e) => toggleCodes(e.target.checked)} />
                  Allow guest access by email code
                </label>
              )}
              <label>
                Message (optional)
                <textarea aria-label="Invitation message" maxLength={500} rows={2} value={note} onChange={(e) => message(e.target.value)} />
              </label>
              {visitor ? (
                <p>
                  Send the guest link yourself. The recipient can request a code at this address to view and download this file without an
                  account. Only the Files inbox shows your message.
                </p>
              ) : (
                <p>The recipient must accept with a verified Admetos account. This invitation appears in Files. No email is sent.</p>
              )}
              {!settings.externalEdits && manager && <p>You can enable external editing in Sharing policy.</p>}
            </>
          ) : (
            <div className="files-invite-check">
              <b>Outside this workspace</b>
              <p>
                {email} · {names[role]} · Until {formatGrantTime(until.value!)} ({zone})
              </p>
              <p>
                {folder ? "Includes current and future files in this folder. " : ""}The original stays here. Recipients can download the
                current revision.
                {role === "editor" ? " Editors can replace files using your storage. They cannot grant access to other people." : ""}
              </p>
              {visitor && (
                <p>
                  Email codes work until {formatGrantTime(new Date(Math.min(Date.parse(until.value!), Date.now() + 7 * day)).toISOString())}{" "}
                  or until they accept in Files. Each visit lasts up to 30 minutes. You’ll need to send the link.
                </p>
              )}
              {note && <blockquote>{note}</blockquote>}
            </div>
          )}
          <div className="files-form-footer">
            {confirm && (
              <Button type="button" onClick={() => set(false)}>
                Back
              </Button>
            )}
            <Button type="submit" variant="primary" disabled={!!until.error || !until.value} loading={busy}>
              {confirm ? (visitor ? "Create guest link" : "Invite account") : "Review invitation"}
            </Button>
          </div>
        </form>
      )}
      {warning && <p role="alert">{warning}</p>}
      {success && <p role="status">{success}</p>}
      {!!grants.data?.length && (
        <section>
          <h3>Account invitations</h3>
          {grants.data.map((grant) => (
            <InviteRow
              paused={paused}
              key={grant.id + grant.role + grant.expiresAt}
              item={item}
              folder={folder}
              grant={grant}
              reload={reload}
            />
          ))}
        </section>
      )}
    </div>
  );
}

function InviteRow({
  grant,
  item,
  folder,
  reload,
  paused,
}: {
  paused?: boolean;
  grant: FilesInvite;
  item: string;
  folder: boolean;
  reload: () => void;
}) {
  const { policy } = useOrganizer();
  const client = useClient();
  const [expanded, toggle] = useState(false),
    [review, show] = useState(false),
    [role, level] = useState(grant.role),
    [warning, report] = useState("");
  const until = useExpiry(grant.expiresAt);
  const [copied, markCopied] = useState("");
  const change = async (action?: "revoke" | "endVisit") => {
    try {
      if (action) await client.files({ op: "inviteDecision", id: grant.id, action });
      else if (!until.value || until.error) return;
      else
        await client.files({
          op: "inviteUpdate",
          id: grant.id,
          role,
          expiresAt: until.value,
          expected: { role: grant.role, expiresAt: grant.expiresAt },
        });
      toggle(false);
      report("");
      reload();
    } catch (err) {
      report(failed(err, "Updating access"));
    }
  };
  return (
    <div className="files-invite-row">
      <div>
        <b>{grant.email}</b>
        <p>
          {grant.state === "accepted" ? "Accepted" : "Pending"} · {names[grant.role]} · Until {formatGrantTime(grant.expiresAt)}
        </p>
      </div>
      {grant.visitor && policy.data?.visitorCodes && (
        <div className="files-invite-check">
          <p>
            Guest access by email code until {formatGrantTime(grant.visitor.expiresAt)}
            {grant.visitor.verifiedAt ? " · Last verified " + formatGrantTime(grant.visitor.verifiedAt) : ""}
          </p>
          <input
            readOnly
            aria-label={"Guest link for " + grant.email}
            value={grant.visitor.url}
            onFocus={(e) => e.currentTarget.select()}
          />
          <div className="files-form-footer">
            <Button
              size="sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(grant.visitor!.url);
                  markCopied("Guest link copied.");
                } catch {
                  markCopied("Select the link to copy it manually.");
                }
              }}
            >
              Copy guest link
            </Button>
            <Button size="sm" onClick={() => void change("endVisit")}>
              Turn off email codes
            </Button>
          </div>
          {copied && <p role="status">{copied}</p>}
        </div>
      )}
      <div className="files-form-footer">
        {grant.state === "accepted" && !folder && (
          <Button size="sm" onClick={() => show(!review)}>
            Review notes
          </Button>
        )}
        <Button
          disabled={paused}
          size="sm"
          onClick={() => {
            level(grant.role);
            until.reset(grant.expiresAt);
            toggle(!expanded);
          }}
        >
          Change access
        </Button>
        <Button size="sm" onClick={() => void change("revoke")}>
          Revoke
        </Button>
      </div>
      {expanded && !paused && (
        <div className="files-form-stack">
          <RoleChoice role={role} set={level} label="New invitation role" edit={!!policy.data?.externalEdits} />
          <ExpiryField label="Change invitation expiration" state={until} required />
          <p>
            {role === "editor"
              ? "This permits file replacements and uses your account’s storage."
              : "Changes apply to this invitation only."}
          </p>
          {grant.visitor && <p>Changing the role or expiry also ends email code access.</p>}
          <Button disabled={!until.value || !!until.error} onClick={() => void change()}>
            Save access
          </Button>
        </div>
      )}
      {review && <OwnerReview item={item} invitation={grant.id} />}
      {warning && <p role="alert">{warning}</p>}
    </div>
  );
}
function OwnerReview({ item, invitation }: { item: string; invitation: string }) {
  const file = useResource("files:owner-review:" + item, (c) => c.driveFile(item));
  return file.data?.item.versionId ? <GuestNotes file={item} version={file.data.item.versionId} id={invitation} writable /> : null;
}

export function GuestNotes({ file, version, id, writable }: { file: string; version: string; id: string; writable: boolean }) {
  const resource = useResource("files:guest-review:" + id + ":" + file + ":" + version, (c) => c.files({ op: "review", id, file }));
  const {
    inbox: { reload },
  } = useOrganizer();
  useEffect(() => {
    if (resource.data && !resource.error) reload();
  }, [resource.data, resource.error, reload]);
  const client = useClient();
  const [body, set] = useState(""),
    [warning, report] = useState(""),
    [busy, wait] = useState(false);
  return (
    <section className="files-form-stack files-guest-notes">
      <h3>Review notes</h3>
      <p>Only you and the person on this invitation can read this conversation.</p>
      {!resource.error && resource.data?.more && (
        <Button
          size="sm"
          loading={busy}
          onClick={async () => {
            const current = resource.data;
            if (!current?.items[0]) return;
            wait(true);
            try {
              const previous = await client.files({ op: "review", id, file, before: current.items[0].id });
              resource.set({ ...previous, items: [...previous.items, ...current.items] });
              report("");
            } catch (e) {
              report(failed(e, "Loading earlier notes"));
            } finally {
              wait(false);
            }
          }}
        >
          Earlier notes
        </Button>
      )}
      <div>
        {!resource.error &&
          resource.data?.items.map((note) => (
            <article key={note.id}>
              <small>
                {note.mine ? "You" : "Collaborator"} · {stamp(note.at)}
                {note.version !== version ? " · Earlier version" : ""}
              </small>
              <blockquote dir="auto">{note.body}</blockquote>
            </article>
          ))}
      </div>
      {resource.error && <p role="alert">Review unavailable. Refresh to check access.</p>}
      {writable && !resource.error && (
        <textarea
          rows={3}
          maxLength={4000}
          aria-label="Review note"
          placeholder="Write a note about this revision"
          value={body}
          onChange={(e) => set(e.target.value)}
        />
      )}
      {warning && <p role="alert">{warning}</p>}
      <div className="files-form-footer">
        <Button size="sm" onClick={resource.reload}>
          Refresh notes
        </Button>
        {writable && (
          <Button
            size="sm"
            disabled={!body.trim()}
            loading={busy}
            onClick={async () => {
              wait(true);
              try {
                resource.set(await client.files({ op: "review", id, file, post: { body, version } }));
                set("");
                report("");
              } catch (e) {
                report(failed(e, "Posting the note"));
              } finally {
                wait(false);
              }
            }}
          >
            Post note
          </Button>
        )}
      </div>
    </section>
  );
}

export function AskForAccess({ id, refresh }: { id: string; refresh: () => void }) {
  const client = useClient();
  const { inbox } = useOrganizer();
  const [role, level] = useState<DriveRole>("viewer"),
    [note, set] = useState(""),
    [success, sent] = useState(false),
    [warning, report] = useState("");
  const [busy, wait] = useState(false);
  return (
    <div className="files-access-blocked">
      <div className="files-form-stack">
        <SymbolIcon name="lock" size={32} />
        <h2>Item unavailable</h2>
        <p>Check the link or switch to an account with access.</p>
        {success ? (
          <p role="status">If the item is available for sharing, a manager will see your request. Check the Files inbox for a reply.</p>
        ) : !inbox.data?.verified ? (
          <p>{issuerHint}</p>
        ) : (
          <>
            <RoleChoice role={role} set={level} edit label="Requested access" />
            <label>
              Message (optional)
              <textarea rows={2} maxLength={500} value={note} onChange={(e) => set(e.target.value)} />
            </label>
            <p>Your verified email will be visible to the people who can approve access.</p>
            <Button
              disabled={busy}
              loading={busy}
              variant="primary"
              onClick={async () => {
                wait(true);
                try {
                  await client.files({ op: "askAccess", id, role, note });
                  sent(true);
                  report("");
                } catch (e) {
                  report(failed(e, "Requesting access"));
                } finally {
                  wait(false);
                }
              }}
            >
              Request access
            </Button>
          </>
        )}
        {!!warning && <p role="alert">{warning}</p>}
        <Button onClick={refresh}>Check access</Button>
      </div>
    </div>
  );
}

type Reader = (file: string) => void;
export function SharingPolicy({ close }: { close: () => void }) {
  const { policy, workspace, personal, commands, inbox } = useOrganizer();
  const client = useClient();
  const [patch, set] = useState<Partial<FilesPolicy>>({}),
    [busy, wait] = useState(false),
    [error, report] = useState("");
  const current = policy.data;
  if (!current)
    return (
      <Modal open title="Sharing policy" onClose={close}>
        <p>Settings unavailable.</p>
        <Button onClick={policy.reload}>Retry</Button>
      </Modal>
    );
  const value = { ...current, ...patch };
  const stopVisits = !!current.visitorCodes && (!value.visitorCodes || !value.external);
  const restrict =
    stopVisits ||
    (current.links && !value.links) ||
    (current.external && !value.external) ||
    (current.externalEdits && !value.externalEdits);
  const fields: { key: keyof FilesPolicy; label: string; hide?: boolean }[] = [
    { key: "external", label: "Allow verified accounts outside this workspace" },
    { key: "externalEdits", label: "Allow invited editors to upload replacements", hide: !value.external },
    {
      key: "visitorCodes",
      label: "Allow email codes on single-file viewer invitations",
      hide: !value.external || current.visitorCodes === undefined,
    },
    { key: "links", label: "Allow public links and upload requests" },
    { key: "privateStart", label: "Start in Only me when opening Files", hide: personal },
  ];
  return (
    <Modal open title="Sharing policy" onClose={close}>
      <div className="files-form-stack">
        <p>These settings apply to everyone in {workspace}.</p>
        {fields
          .filter((f) => !f.hide)
          .map((f) => (
            <label key={f.key}>
              <input type="checkbox" checked={value[f.key]} onChange={(e) => set({ ...patch, [f.key]: e.target.checked })} />
              {f.label}
            </label>
          ))}
        {value.visitorCodes && value.external && (
          <p>
            Guests with a link and a code sent to their invited address can view and download one file without an account for up to seven
            days. Each invitation requires a separate opt-in.
          </p>
        )}
        {restrict && (
          <div className="files-invite-check">
            <strong>Access will end immediately</strong>
            {stopVisits && <p>All guest codes, links and visits will end.</p>}
            {current.links && !value.links && <p>All public links and upload requests will stop working.</p>}
            {current.external && !value.external ? (
              <p>All active account invitations will be revoked.</p>
            ) : (
              current.externalEdits && !value.externalEdits && <p>All editor invitations will be revoked.</p>
            )}
            <p>Turning these settings back on will not restore the grants.</p>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="files-form-footer">
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              wait(true);
              try {
                policy.set(await client.files({ op: "policy", value }));
                inbox.reload();
                commands.refresh();
                close();
              } catch (e) {
                report(failed(e, "Setting policy"));
                wait(false);
              }
            }}
          >
            {restrict ? "Revoke and save" : "Save policy"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function InvitationFolder({ invite, close, open }: { invite: FilesInvite; close: () => void; open: Reader }) {
  const [path, navigate] = useState<string[]>([invite.target!.id]),
    [cursors, pages] = useState<string[]>([]);
  const folder = path[path.length - 1]!,
    cursor = cursors.at(-1);
  const data = useResource("files:invite-folder:" + invite.id + ":" + folder + ":" + (cursor ?? ""), (c) =>
    c.files({ op: "inviteFolder", id: invite.id, folder, cursor }),
  );
  return (
    <Modal open title={data.data?.folder ?? "Shared folder"} onClose={close}>
      <div className="files-form-stack">
        <p>
          Shared by {invite.email} · {names[invite.role]}
        </p>
        {path.length > 1 && (
          <button
            className="files-link"
            onClick={() => {
              navigate(path.slice(0, -1));
              pages([]);
            }}
          >
            ‹ Parent folder
          </button>
        )}
        {data.error ? (
          <p role="alert">This folder is unavailable.</p>
        ) : !data.data ? (
          <p>Loading folder…</p>
        ) : !data.data.items.length ? (
          <p>This folder is empty.</p>
        ) : (
          <div className="files-guest-list">
            {data.data.items.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  if (d.folder) {
                    navigate([...path, d.id]);
                    pages([]);
                  } else {
                    close();
                    open(d.id);
                  }
                }}
              >
                <SymbolIcon name={d.folder ? "folder" : "file"} />
                <span dir="auto">{d.name}</span>
                <SymbolIcon name="right" size={14} />
              </button>
            ))}
          </div>
        )}
        <div className="files-form-footer">
          {cursor && <Button onClick={() => pages(cursors.slice(0, -1))}>Previous</Button>}
          {data.data?.cursor && <Button onClick={() => pages([...cursors, data.data!.cursor!])}>Next</Button>}
          <Button onClick={close}>Done</Button>
        </div>
      </div>
    </Modal>
  );
}

export function Inbox({ open, shared = false, storage }: { open: Reader; shared?: boolean; storage?: DriveUsageView }) {
  const { records,policy,assignments,inbox, awaiting, handoffs, personal, workspace, visit, manager, show, commands } = useOrganizer();
  const client = useClient();
  const alerts=useCommentAlerts(!shared);
  const [params]=useSearchParams();
  const focus=params.get("activity");
  const [page, choose] = useState<"records" | "comments" | "attention" | "reviews" | "sent" | "spam" | "blocked" | "approvals" | "handoffs" | "assignments">(focus==="spam"?"spam":focus==="records"?"records":focus==="comments"?"comments":focus==="approvals"&&!personal?"approvals":"attention");
  const [thread, follow] = useState("");
  const [invite, explore] = useState<FilesInvite>();
  const [busy, wait] = useState(false),
    [error, report] = useState("");
  const data = inbox.error ? undefined : inbox.data;
  const unseen = data?.conversations.filter((t) => t.unread).length ?? 0;
  const run: Job = async (work, done) => {
    if (busy) return;
    wait(true);
    report("");
    try {
      await work();
      inbox.reload();
      commands.refresh();
      done?.();
    } catch (err) {
      report(failed(err, "Updating your inbox"));
    } finally {
      wait(false);
    }
  };
  const browse = (d: SharedTarget) => (d.folder ? visit({ folder: d.id }) : open(d.id));
  const pending = data?.incoming.filter((a) => a.state === "pending") ?? [];
  const tabs = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<"spam" | "restore" | "report" | "block" | "decline">();
  function changed(action: NonNullable<typeof result>) {
    setResult(action);
    inbox.reload();
    commands.refresh();
  }
  useEffect(() => {
    setResult(undefined);
    if (shared) return;
    const strip = tabs.current;
    const selected = strip?.querySelector<HTMLElement>("button[aria-pressed=true]");
    if (!strip || !selected) return;
    const box = strip.getBoundingClientRect(), tab = selected.getBoundingClientRect();
    if (tab.left < box.left || tab.right > box.right) strip.scrollLeft += (tab.left + tab.right - box.left - box.right) / 2;
  }, [page, shared]);
  const accepted = data?.incoming.filter((a) => a.state === "accepted") ?? [];
  if (shared && !accepted.length && !result) return null;
  const noWaiting = !storage?.storageRequests && !records.count&&!alerts.unread&&!assignments.count&&!handoffs.data?.incoming && !awaiting && !pending.length && !data?.requests.length && !data?.notices.length && !unseen;
  return (
    <section className="files-inbox" aria-label={shared ? "Accepted invitations" : "Files inbox"} aria-busy={busy}>
      {!shared && (
        <>
          <div className="files-heading">
            <div className="files-title">
              <h2>Files inbox</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2"><DigestOptions/>{manager && <Button onClick={() => show("policy")}>Sharing policy</Button>}</div>
          </div>
          {focus==="expired"&&<p className="files-notice" role="status">That notification expired or belongs to another sign-in. You’re viewing your current inbox.</p>}
          <div className="files-inbox-tabs" ref={tabs}>
            <button aria-pressed={page === "attention"} onClick={() => choose("attention")}>
              Needs attention
            </button>
            {!personal && (
              <button aria-pressed={page === "approvals"} onClick={() => choose("approvals")}>
                Approvals{awaiting ? " (" + awaiting + ")" : ""}
              </button>
            )}
            {!personal && (
              <button aria-pressed={page === "handoffs"} onClick={() => choose("handoffs")}>
                Handoffs{handoffs.data?.incoming ? " (" + handoffs.data.incoming + ")" : ""}
              </button>
            )}
            <button aria-pressed={page==="records"} onClick={()=>choose("records")}>Reading &amp; signatures{records.count?" ("+records.count+")":""}</button>
            {alerts.on&&<button aria-pressed={page==="comments"} onClick={()=>choose("comments")}>Comments{alerts.unread?" ("+alerts.unread+")":""}</button>}
            {assignments.on&&<button aria-pressed={page==="assignments"} onClick={()=>choose("assignments")}>Assignments{assignments.count?" ("+assignments.count+(assignments.more?"+":"")+")":""}</button>}
            <button aria-pressed={page === "reviews"} onClick={() => choose("reviews")}>
              Reviews{unseen ? " (" + unseen + ")" : ""}
            </button>
            <button aria-pressed={page === "sent"} onClick={() => choose("sent")}>
              Sent
            </button>
            <button aria-pressed={page === "spam"} onClick={() => choose("spam")}>Spam</button>
            <button aria-pressed={page === "blocked"} onClick={() => choose("blocked")}>
              Blocked
            </button>
          </div>
          {inbox.error ? (
            <p className="files-warning" role="alert">
              The inbox couldn’t load. <button onClick={inbox.reload}>Retry</button>
            </p>
          ) : !data ? (
            <p role="status">Loading inbox…</p>
          ) : !data.verified ? (
            <p className="files-notice">{issuerHint}</p>
          ) : null}
        </>
      )}
      {error && (
        <p className="files-warning" role="alert">
          {error}
        </p>
      )}
      {result && <p className="files-notice" role="status">
        {result === "spam" ? "Moved to spam." : result === "restore" ? "Restored to your inbox. Review it before accepting." :
          result === "report" ? "Reported and blocked." : result === "block" ? "Sender blocked." : "Invitation deleted."}{" "}
        {result === "spam" && (shared ? <a className="files-link" href="/files?view=inbox&activity=spam">View spam</a> :
          <button className="files-link" onClick={() => choose("spam")}>View spam</button>)}
        {result === "restore" && <button className="files-link" onClick={() => choose("attention")}>Review invitations</button>}
      </p>}
      {!shared && page === "spam" && data?.verified && <SpamList done={changed} />}
      {!shared && !personal && (page === "attention" || page === "handoffs") && <HandoffQueue incomingOnly={page === "attention"} />}
      {!shared&&(page==="comments"||page==="attention")&&<CommentAlerts alerts={alerts} compact={page==="attention"} showAll={()=>choose("comments")}/>}
      {!shared&&(page==="records"||page==="attention"&&!!records.count)&&<RecordQueue compact={page==="attention"}/>}
      {!shared&&page==="assignments"&&<FileAssignments/>}
      {!shared&&page==="attention"&&!!assignments.count&&<FileAssignments compact/>}
      {!shared && page === "approvals" && <ApprovalQueue />}
      {!shared && page === "attention" && !!awaiting && <ApprovalQueue compact />}
      {data && (
        <div inert={busy}>
          {!shared && page === "reviews" && !data.conversations.length && (
            <p className="files-notice">Notes on account invitations appear here.</p>
          )}
          {!shared && (page === "reviews" || page === "attention") && (
            <ul className="files-inbox-list">
              {data.conversations
                .filter((t) => page === "reviews" || t.unread > 0)
                .map((t) => {
                  const key = t.invitation + ":" + t.file;
                  const active = thread === key && page === "reviews";
                  return (
                    <li key={key}>
                      <div className="files-inbox-info">
                        <b dir="auto">{t.name}</b>
                        <p>
                          {t.unread ? t.unread + " unread · " : ""}Review with {t.email} · {stamp(t.at)}
                        </p>
                        {active && <GuestNotes id={t.invitation} file={t.file} version={t.version} writable={t.writable} />}
                      </div>
                      <div className="files-inbox-buttons">
                        <Button size="sm" onClick={() => open(t.file)}>
                          Open file
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => {
                            follow(active ? "" : key);
                            choose("reviews");
                          }}
                        >
                          {active ? "Close notes" : "Read notes"}
                        </Button>
                      </div>
                    </li>
                  );
                })}
            </ul>
          )}
          {!shared && page === "attention" && (
            <>
              {noWaiting && <p className="files-notice">You’re caught up. Invitations and access requests will appear here.</p>}
              <ul className="files-inbox-list">
                {storage && <CapacityLink usage={storage} reload={commands.refresh} inbox/>}
                {data.requests.map((request) => (
                  <Decision key={request.id} request={request} edit={!!policy.data?.externalEdits} run={run} />
                ))}
                {data.notices.map((n) => (
                  <li key={n.id}>
                    <div className="files-inbox-info">
                      <b dir="auto">{n.target.name}</b>
                      <p>
                        Shared with you in {workspace} · {stamp(n.at)}
                      </p>
                      {n.note && <blockquote dir="auto">{n.note}</blockquote>}
                    </div>
                    <div className="files-inbox-buttons">
                      <Button size="sm" onClick={() => run(() => client.files({ op: "acknowledge", id: n.id }))}>
                        Mark as read
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() =>
                          run(
                            () => client.files({ op: "acknowledge", id: n.id }),
                            () => browse(n.target),
                          )
                        }
                      >
                        Open
                      </Button>
                    </div>
                  </li>
                ))}
                {pending.map((a) => (
                  <li key={a.id}>
                    <div className="files-inbox-info">
                      <b>{a.email}</b>
                      <p>
                        Account invitation · {names[a.role]} · Until {dated(a.expiresAt)}
                      </p>
                      {a.note && (
                        <details>
                          <summary>Show message</summary>
                          <blockquote dir="auto">{a.note}</blockquote>
                        </details>
                      )}
                      <small>Accept to open in {workspace}. The original stays with the sender.</small>
                    </div>
                    <div className="files-inbox-buttons">
                      <InvitationSafety id={a.id} sender={a.email} done={changed} />
                      <Button size="sm" onClick={() => run(() => client.files({ op: "inviteDecision", id: a.id, action: "decline" }))}>
                        Decline
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => run(() => client.files({ op: "inviteDecision", id: a.id, action: "accept" }))}
                      >
                        Accept
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              {!!data.decisions.length && (
                <details className="files-decisions">
                  <summary>Access decisions</summary>
                  {data.decisions.map((r) => (
                    <p key={r.id}>
                      {r.approved ? "Approved · Open the item below" : "Access declined"} · {stamp(r.at)}
                    </p>
                  ))}
                </details>
              )}
            </>
          )}
          {(shared || page === "attention") && !!accepted.length && (
            <>
              <h3>Shared from other accounts</h3>
              <ul className="files-inbox-list">
                {accepted.map((a) => (
                  <li key={a.id}>
                    <SymbolIcon name={a.target?.folder ? "folder" : "file"} size={22} />
                    <div className="files-inbox-info">
                      <b dir="auto">{a.target?.name ?? "Original unavailable"}</b>
                      <p>
                        {a.email} · {names[a.role]} · Until {dated(a.expiresAt)}
                      </p>
                    </div>
                    <div className="files-inbox-buttons">
                      <InvitationSafety id={a.id} sender={a.email} done={changed} accepted />
                      <Button size="sm" onClick={() => run(() => client.files({ op: "inviteDecision", id: a.id, action: "leave" }))}>
                        Leave
                      </Button>
                      {a.target && (
                        <Button size="sm" variant="primary" onClick={() => (a.target!.folder ? explore(a) : open(a.target!.id))}>
                          Open
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!shared && page === "sent" && (
            <ul className="files-inbox-list">
              {!data.outgoing.length && <li>No invitations sent.</li>}
              {data.outgoing.map((a) => (
                <li key={a.id}>
                  <div className="files-inbox-info">
                    <b>{a.email}</b>
                    <p>
                      {a.target?.name ?? "Original unavailable"} · {names[a.role]} · {a.state}
                    </p>
                    <small>
                      Sent {stamp(a.createdAt)}
                      {a.acceptedAt ? " · Accepted " + stamp(a.acceptedAt) : ""} · Expires {dated(a.expiresAt)}
                    </small>
                    {a.note && <blockquote>{a.note}</blockquote>}
                  </div>
                  <div className="files-inbox-buttons">
                    {a.target && (
                      <Button size="sm" onClick={() => browse(a.target!)}>
                        Open
                      </Button>
                    )}
                    {(a.state === "accepted" || a.state === "pending") && (
                      <Button size="sm" onClick={() => run(() => client.files({ op: "inviteDecision", id: a.id, action: "revoke" }))}>
                        Revoke
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {!shared && page === "blocked" && (
            <ul className="files-inbox-list">
              {!data.blocked.length && <li>No blocked senders.</li>}
              {data.blocked.map((b) => (
                <li key={b.id}>
                  <div className="files-inbox-info">
                    <b>{b.email}</b>
                    <p>{b.reported ? "Reported and blocked" : "Blocked"}</p>
                  </div>
                  <Button size="sm" onClick={() => run(() => client.files({ op: "unblock", user: b.id }))}>
                    Unblock
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {invite && <InvitationFolder invite={invite} close={() => explore(undefined)} open={open} />}
    </section>
  );
}
