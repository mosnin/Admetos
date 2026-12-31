import { InlineAction } from "../../components/actions";
import { RadioGroup, RadioGroupItem } from "../../../.apollo/build/controls";
import { useState } from "react";
import type { InboxReplies } from "@admetos/contracts";
import { Button, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { failed } from "./actions/feedback";
import { formatGrantTime } from "./access-time";
import "./spam.css";

type Action = "spam" | "decline" | "block" | "report";
const choices = {
  spam: ["Move to spam", "Hide this invitation for up to 30 days or until it expires. You can restore it to your inbox for review."],
  decline: ["Delete invitation", "Permanently decline this invitation. The sender keeps the original."],
  block: ["Block sender", "Decline invitations from this sender and stop future prompts. Unblocking won’t restore access."],
  report: [
    "Report and block",
    "Block the sender and record an abuse report for review in the sending workspace. All their invitations will be declined.",
  ],
};
type Done = (action: Action | "restore") => void;
export function InvitationSafety({
  id,
  sender,
  accepted,
  inSpam,
  done,
}: {
  id: string;
  sender: string;
  accepted?: boolean;
  inSpam?: boolean;
  done: Done;
}) {
  const [option, set] = useState<Action>();
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const client = useClient();
  const close = () => {
    if (!busy) {
      set(undefined);
      report("");
    }
  };
  const options: Action[] = inSpam ? ["decline", "block", "report"] : ["spam", "block", "report"];
  async function save(action: Action) {
    if (busy) return;
    wait(true);
    report("");
    try {
      await client.files({ op: "inviteDecision", id, action });
      set(undefined);
      done(action);
    } catch (e) {
      report(failed(e, "Updating this invitation"));
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <InlineAction type="button" className="files-link" onClick={() => set(options[0])}>
        {inSpam ? "Delete or block" : "Spam or block"}
      </InlineAction>
      {option && (
        <Modal
          open
          title="Unwanted invitation"
          onClose={close}
          footer={
            <>
              <Button disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button variant={option === "spam" ? "primary" : "danger"} disabled={busy} onClick={() => void save(option)}>
                {choices[option][0]}
              </Button>
            </>
          }
        >
          <div className="files-spam-options">
            <p>
              From <strong dir="auto">{sender}</strong>
            </p>
            {accepted && (
              <p>This will end your access through this invitation immediately. You’ll need to accept again if you restore it.</p>
            )}
            <fieldset disabled={busy}>
              <legend className="sr-only">Choose what to do</legend>
              <RadioGroup aria-label="Choose what to do" name={"invitation-safety-" + id} disabled={busy} value={option ?? ""} onValueChange={v => set(v as Action)}>
              {options.map((key) => (
                <label key={key}>
                  <RadioGroupItem value={key} />
                  <span>
                    <strong>{choices[key][0]}</strong>
                    <small>{choices[key][1]}</small>
                  </span>
                </label>
              ))}
              </RadioGroup>
            </fieldset>
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
    </>
  );
}

type Cursor = NonNullable<InboxReplies["spamInvitations"]["next"]>;
export function SpamList({ done }: { done: Done }) {
  const [pages, go] = useState<Cursor[]>([]);
  const [saving, set] = useState("");
  const [error, report] = useState("");
  const client = useClient();
  const before = pages.at(-1);
  const page = useResource(
    "files:spam:" + (before?.at ?? 0) + ":" + (before?.id ?? ""),
    (c) => c.files({ op: "spamInvitations", before }),
    "fresh",
  );
  const next = page.data?.next;
  function changed(action: Parameters<Done>[0]) {
    report("");
    page.reload();
    done(action);
  }
  async function restore(id: string) {
    if (saving) return;
    set(id);
    report("");
    try {
      await client.files({ op: "inviteDecision", id, action: "restore" });
      changed("restore");
    } catch (e) {
      report(failed(e, "Restoring this invitation"));
      page.reload();
    } finally {
      set("");
    }
  }
  return (
    <section aria-label="Spam invitations" className="files-spam">
      <header>
        <h3>Spam</h3>
        <InlineAction className="files-link" type="button" onClick={page.reload}>
          Refresh
        </InlineAction>
      </header>
      <p>
        Invitations expire here after 30 days or sooner if the sender set an earlier date. Restore to review an invitation before accepting
        it.
      </p>
      {error && <p role="alert">{error}</p>}
      {page.error ? (
        <p role="alert">Couldn’t load spam. Refresh to try again.</p>
      ) : !page.data ? (
        <p role="status">Checking for spam…</p>
      ) : !page.data.items.length ? (
        <p className="files-notice">{pages.length ? "No more invitations here." : "No invitations in spam."}</p>
      ) : (
        <ul className="files-inbox-list" aria-busy={!!saving} inert={!!saving}>
          {page.data.items.map((row) => (
            <li key={row.id}>
              <div className="files-inbox-info">
                <b dir="auto">{row.sender}</b>
                <p>
                  {row.role === "viewer" ? "View" : row.role === "commenter" ? "Comment" : "Edit"} · Moved {stamp(row.moved)}
                </p>
                <small>Auto-deletes {formatGrantTime(row.until)}</small>
              </div>
              <div className="files-inbox-buttons">
                <InvitationSafety id={row.id} sender={row.sender} inSpam done={changed} />
                <Button size="sm" onClick={() => void restore(row.id)}>
                  {saving === row.id ? "Restoring…" : "Restore to inbox"}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {(pages.length > 0 || next) && (
        <div className="files-inbox-buttons">
          <Button disabled={!pages.length || !!saving} onClick={() => go(pages.slice(0, -1))}>
            Previous
          </Button>
          <Button disabled={!next || !!saving} onClick={() => next && go([...pages, next])}>
            Next
          </Button>
        </div>
      )}
    </section>
  );
}
