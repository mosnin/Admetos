import { useOrganizer } from "./organizer";
import { useResource, useClient } from "../../lib/data";
import { useState, useEffect } from "react";
import type { DriveRole, FilesInvite } from "@admetos/contracts";
import { useExpiry, ExpiryField } from "./expiry-field";
import { failed } from "./actions/feedback";
import { RoleChoice } from "./access-decision";
import { formatGrantTime } from "./access-time";
import { Button } from "../../components/ui";
import { stamp } from "../../lib/format";

export const names = { viewer: "Can view", commenter: "Can comment", editor: "Can edit" };

const day = 86400000;

const expires = (days: number) => new Date(Date.now() + day * days - 1000).toISOString();

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export const issuerHint = "Sign in again with a verified Admetos email to use account invitations.";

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
