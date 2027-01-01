import { ChevronRight as JigChevronRight } from "@orbit/core/icons";
import { InlineAction, RowAction } from "../../components/actions";
import { filesRoot } from "../../lib/dashboard";
import { useClient, useResource } from "../../lib/data";
import { useOrganizer } from "./organizer";
import { useState, useRef, useEffect } from "react";
import type { FilesPolicy, FilesInvite, SharedTarget } from "@admetos/contracts";
import { SymbolIcon } from "./symbol";
import { issuerHint, names, GuestNotes } from "./invitations";
import { type Job, Decision } from "./access-decision";
import { Button, CheckField, Modal } from "../../components/ui";
import { failed } from "./actions/feedback";
import type { DriveUsageView } from "../../client/types";
import { useCommentAlerts, CommentAlerts } from "./activity";
import { useSearchParams } from "react-router";
import { DigestOptions } from "./digest-options";
import { SpamList, InvitationSafety } from "./spam";
import { HandoffQueue } from "./handoff";
import { RecordQueue } from "./record-queue";
import { FileAssignments } from "./work-items";
import { ApprovalQueue } from "./approval-queue";
import { stamp } from "../../lib/format";
import { CapacityLink } from "./storage-requests";

export { InviteAccounts, GuestNotes } from "./invitations";

const dated = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export { AskForAccess } from "./request-access";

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
            <CheckField key={f.key} checked={value[f.key]} onChange={(e) => set({ ...patch, [f.key]: e.target.checked })} label={<>{f.label}</>} />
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
          <InlineAction
            className="files-link"
            onClick={() => {
              navigate(path.slice(0, -1));
              pages([]);
            }}
          >
            ‹ Parent folder
          </InlineAction>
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
              <RowAction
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
                <JigChevronRight aria-hidden size={14} />
              </RowAction>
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
  const { records, policy, assignments, inbox, awaiting, handoffs, personal, workspace, visit, manager, show, commands } = useOrganizer();
  const client = useClient();
  const alerts = useCommentAlerts(!shared);
  const [params] = useSearchParams();
  const focus = params.get("activity");
  const [page, choose] = useState<
    "records" | "comments" | "attention" | "reviews" | "sent" | "spam" | "blocked" | "approvals" | "handoffs" | "assignments"
  >(
    focus === "spam"
      ? "spam"
      : focus === "records"
        ? "records"
        : focus === "comments"
          ? "comments"
          : focus === "approvals" && !personal
            ? "approvals"
            : "attention",
  );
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
  const [activePage, setActivePage] = useState({ page, shared });
  if (activePage.page !== page || activePage.shared !== shared) {
    setActivePage({ page, shared });
    setResult(undefined);
  }
  useEffect(() => {
    if (shared) return;
    const strip = tabs.current;
    const selected = strip?.querySelector<HTMLElement>("button[aria-pressed=true]");
    if (!strip || !selected) return;
    const box = strip.getBoundingClientRect(),
      tab = selected.getBoundingClientRect();
    if (tab.left < box.left || tab.right > box.right) strip.scrollLeft += (tab.left + tab.right - box.left - box.right) / 2;
  }, [page, shared]);
  const accepted = data?.incoming.filter((a) => a.state === "accepted") ?? [];
  if (shared && !accepted.length && !result) return null;
  const noWaiting =
    !storage?.storageRequests &&
    !records.count &&
    !alerts.unread &&
    !assignments.count &&
    !handoffs.data?.incoming &&
    !awaiting &&
    !pending.length &&
    !data?.requests.length &&
    !data?.notices.length &&
    !unseen;
  return (
    <section className="files-inbox" aria-label={shared ? "Accepted invitations" : "Files inbox"} aria-busy={busy}>
      {!shared && (
        <>
          <div className="files-heading">
            <div className="files-title">
              <h2>Files inbox</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <DigestOptions />
              {manager && <Button onClick={() => show("policy")}>Sharing policy</Button>}
            </div>
          </div>
          {focus === "expired" && (
            <p className="files-notice" role="status">
              That notification expired or belongs to another sign-in. You’re viewing your current inbox.
            </p>
          )}
          <div className="files-inbox-tabs" ref={tabs}>
            <RowAction aria-pressed={page === "attention"} onClick={() => choose("attention")}>
              Needs attention
            </RowAction>
            {!personal && (
              <RowAction aria-pressed={page === "approvals"} onClick={() => choose("approvals")}>
                Approvals{awaiting ? " (" + awaiting + ")" : ""}
              </RowAction>
            )}
            {!personal && (
              <RowAction aria-pressed={page === "handoffs"} onClick={() => choose("handoffs")}>
                Handoffs{handoffs.data?.incoming ? " (" + handoffs.data.incoming + ")" : ""}
              </RowAction>
            )}
            <RowAction aria-pressed={page === "records"} onClick={() => choose("records")}>
              Reading &amp; signatures{records.count ? " (" + records.count + ")" : ""}
            </RowAction>
            {alerts.on && (
              <RowAction aria-pressed={page === "comments"} onClick={() => choose("comments")}>
                Comments{alerts.unread ? " (" + alerts.unread + ")" : ""}
              </RowAction>
            )}
            {assignments.on && (
              <RowAction aria-pressed={page === "assignments"} onClick={() => choose("assignments")}>
                Assignments{assignments.count ? " (" + assignments.count + (assignments.more ? "+" : "") + ")" : ""}
              </RowAction>
            )}
            <RowAction aria-pressed={page === "reviews"} onClick={() => choose("reviews")}>
              Reviews{unseen ? " (" + unseen + ")" : ""}
            </RowAction>
            <RowAction aria-pressed={page === "sent"} onClick={() => choose("sent")}>
              Sent
            </RowAction>
            <RowAction aria-pressed={page === "spam"} onClick={() => choose("spam")}>
              Spam
            </RowAction>
            <RowAction aria-pressed={page === "blocked"} onClick={() => choose("blocked")}>
              Blocked
            </RowAction>
          </div>
          {inbox.error ? (
            <p className="files-warning" role="alert">
              The inbox couldn’t load. <RowAction onClick={inbox.reload}>Retry</RowAction>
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
      {result && (
        <p className="files-notice" role="status">
          {result === "spam"
            ? "Moved to spam."
            : result === "restore"
              ? "Restored to your inbox. Review it before accepting."
              : result === "report"
                ? "Reported and blocked."
                : result === "block"
                  ? "Sender blocked."
                  : "Invitation deleted."}{" "}
          {result === "spam" &&
            (shared ? (
              <a className="files-link" href={filesRoot + "?view=inbox&activity=spam"}>
                View spam
              </a>
            ) : (
              <InlineAction className="files-link" onClick={() => choose("spam")}>
                View spam
              </InlineAction>
            ))}
          {result === "restore" && (
            <InlineAction className="files-link" onClick={() => choose("attention")}>
              Review invitations
            </InlineAction>
          )}
        </p>
      )}
      {!shared && page === "spam" && data?.verified && <SpamList done={changed} />}
      {!shared && !personal && (page === "attention" || page === "handoffs") && <HandoffQueue incomingOnly={page === "attention"} />}
      {!shared && (page === "comments" || page === "attention") && (
        <CommentAlerts alerts={alerts} compact={page === "attention"} showAll={() => choose("comments")} />
      )}
      {!shared && (page === "records" || (page === "attention" && !!records.count)) && <RecordQueue compact={page === "attention"} />}
      {!shared && page === "assignments" && <FileAssignments />}
      {!shared && page === "attention" && !!assignments.count && <FileAssignments compact />}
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
                {storage && <CapacityLink usage={storage} reload={commands.refresh} inbox />}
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
