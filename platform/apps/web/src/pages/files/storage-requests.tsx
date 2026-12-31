import { InlineAction } from "../../components/actions";
import { useState } from "react";
import type { CapacityCommand, StorageNeed, StorageRequest } from "@admetos/contracts";
import { Button, Input, Modal, Select } from "../../components/ui";
import type { DriveUsageView } from "../../client/types";
import { ClientError } from "../../client/port";
import { useClient, useResource } from "../../lib/data";
import { useOrganizer } from "./organizer";
import { GiB, dollars, projectedMicros } from "./pricing";
import { displayBytes } from "./formats";
import "./storage-requests.css";

const reasons: Record<StorageNeed, string> = {
  project: "Project files",
  media: "Images or recordings",
  migration: "Import from another service",
  backup: "Recovery or backup",
  other: "Other work",
};
const states: Record<StorageRequest["state"], string> = {
  pending: "Waiting for a decision",
  approved: "Approved",
  declined: "Declined",
  withdrawn: "Withdrawn",
  expired: "Expired",
  changed: "The workspace limit changed",
};
const when = (date: string) => new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
type Props = { usage: DriveUsageView; reload: () => void };

export function CapacityLink({ inbox, ...props }: Props & { inbox?: boolean }) {
  const { manager, personal } = useOrganizer();
  const [open, show] = useState(false);
  if (personal) return null;
  const n = props.usage.storageRequests ?? 0;
  if (inbox && !n && !open) return null;
  const trigger = (
    <InlineAction className="files-link" type="button" onClick={() => show(true)}>
      {manager || n ? "Storage requests" : "Request more storage"}
      {n > 0 && (
        <span className="files-budget-badge" aria-hidden>
          {n}
        </span>
      )}
    </InlineAction>
  );
  return (
    <>
      {inbox ? (
        <li>
          <div className="files-inbox-info">
            <b>{manager ? "Review storage requests" : "Storage request updated"}</b>
            <p>
              {manager
                ? n === 1
                  ? "One person requested more space."
                  : n + " people requested more space."
                : "Review the current workspace limit."}
            </p>
          </div>
          {trigger}
        </li>
      ) : (
        trigger
      )}
      {open && <Capacity {...props} close={() => show(false)} />}
    </>
  );
}

function Compare({ usage, prior, wanted }: { usage: DriveUsageView; prior: number; wanted: number }) {
  return (
    <div className="files-quota-compare" aria-live="polite">
      <dl>
        <div>
          <dt>Current limit</dt>
          <dd>{displayBytes(prior)}</dd>
          <dd>{dollars(projectedMicros(usage, prior))} / 30 days</dd>
        </div>
        <div>
          <dt>Requested limit</dt>
          <dd>{displayBytes(wanted)}</dd>
          <dd>{dollars(projectedMicros(usage, wanted))} / 30 days</dd>
        </div>
      </dl>
      <p>
        Estimates assume full use every day. {displayBytes(usage.freeBytes ?? 0)} is included. Charges follow daily peaks. Raising the limit
        alone costs nothing.
      </p>
    </div>
  );
}

function Capacity({ usage, reload, close }: Props & { close: () => void }) {
  const client = useClient();
  const { workspace, members } = useOrganizer();
  const info = useResource("files:capacity", (c) => c.files({ op: "capacityRequests" }), "fresh");
  const data = info.data;
  const [choice, review] = useState<StorageRequest>();
  const [value, set] = useState("");
  const [reason, select] = useState<StorageNeed>("project");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [status, announce] = useState("");
  const [withdraw, confirm] = useState(false);
  const bytes = Math.round(Number(value) * GiB);
  const mine = data?.own;
  const name = (id: string) => members.data?.members.find((m) => m.id === id)?.name ?? "Workspace member";
  const eligible = !!data && !data.manager && mine?.state !== "pending" && data.current < data.ceiling;
  const valid =
    eligible && !!value.trim() && Number.isSafeInteger(bytes) && bytes > data!.current && bytes <= data!.ceiling && bytes >= data!.occupied;
  const stale = choice && (!data?.manager || choice.prior !== data.current || !data.requests.some((r) => r.id === choice.id));
  const run = async (action: CapacityCommand, message: string) => {
    if (busy) return;
    wait(true);
    fail("");
    announce("");
    try {
      await client.files(action);
      announce(message);
      if (action.op === "askCapacity") set("");
    } catch (e) {
      fail(
        e instanceof ClientError && e.code === "conflict"
          ? "The request or limit changed. Review the latest amounts."
          : e instanceof ClientError && e.status === 429
            ? "Too many requests. Try again in an hour."
            : "Couldn’t update this request. Check your connection and workspace role.",
      );
    } finally {
      wait(false);
      review(undefined);
      confirm(false);
      info.reload();
      reload();
    }
  };
  const decide = (accept: boolean) =>
    choice &&
    run(
      { op: "decideCapacity", id: choice.id, prior: choice.prior, wanted: choice.wanted, accept },
      accept ? "Workspace limit raised to " + displayBytes(choice.wanted) + "." : "Request declined. The limit is unchanged.",
    );
  return (
    <Modal
      open
      onClose={() => {
        if (!busy) close();
      }}
      title={choice ? "Review storage request" : "Storage requests"}
      footer={
        <>
          <Button disabled={busy} onClick={() => (choice ? review(undefined) : close())}>
            {choice ? "Back" : "Done"}
          </Button>
          {choice ? (
            <>
              <Button disabled={busy || !!stale} onClick={() => void decide(false)}>
                Decline
              </Button>
              <Button disabled={busy || !!stale} variant="primary" onClick={() => void decide(true)}>
                Raise limit
              </Button>
            </>
          ) : eligible ? (
            <Button
              variant="primary"
              disabled={!valid || busy}
              onClick={() =>
                data && void run({ op: "askCapacity", wanted: bytes, prior: data.current, reason }, "Request sent to workspace managers.")
              }
            >
              Send request
            </Button>
          ) : null}
        </>
      }
    >
      <div className="files-capacity-requests" aria-busy={busy}>
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
        {info.error ? (
          <p role="alert">
            Couldn’t check current limits.{" "}
            <InlineAction type="button" className="files-link" onClick={info.reload}>
              Retry
            </InlineAction>
          </p>
        ) : !data ? (
          <p role="status">Checking workspace limits…</p>
        ) : (
          <>
            <div>
              <h3>{workspace}</h3>
              <p>
                {displayBytes(data.occupied)} used or reserved · {displayBytes(data.current)} limit · {displayBytes(data.ceiling)} maximum
              </p>
            </div>
            {choice ? (
              <>
                {stale ? (
                  <p role="status">This request changed. Go back to see current requests.</p>
                ) : (
                  <>
                    <div className="files-capacity-note">
                      <h3 dir="auto">{name(choice.by)}</h3>
                      <p>
                        {reasons[choice.reason]} · Requested {when(choice.created)}
                      </p>
                    </div>
                    <Compare wanted={choice.wanted} prior={choice.prior} usage={usage} />
                    <p>
                      This changes the limit for everyone in {workspace}. Library budgets, wallet limits and billing holds stay in effect.
                    </p>
                  </>
                )}
              </>
            ) : (
              <>
                {mine && (
                  <section className="files-capacity-note" aria-label="Your latest storage request">
                    <h3>
                      {states[mine.state]} · {displayBytes(mine.wanted)}
                    </h3>
                    <p>
                      {reasons[mine.reason]} ·{" "}
                      {mine.state === "pending"
                        ? "Expires " + when(mine.expires)
                        : when(mine.decided ?? (mine.state === "expired" ? mine.expires : mine.created))}
                    </p>
                    {mine.state === "pending" ? (
                      withdraw ? (
                        <div className="files-capacity-act">
                          <Button size="sm" disabled={busy} onClick={() => confirm(false)}>
                            Keep request
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={busy}
                            onClick={() => void run({ op: "withdrawCapacity", id: mine.id }, "Request withdrawn.")}
                          >
                            Confirm withdrawal
                          </Button>
                        </div>
                      ) : (
                        <InlineAction type="button" className="files-link" disabled={busy} onClick={() => confirm(true)}>
                          Withdraw request
                        </InlineAction>
                      )
                    ) : (
                      !mine.seen &&
                      mine.state !== "expired" && (
                        <InlineAction
                          type="button"
                          disabled={busy}
                          className="files-link"
                          onClick={() => void run({ op: "readCapacity", id: mine.id }, "Marked as read.")}
                        >
                          Mark as read
                        </InlineAction>
                      )
                    )}
                  </section>
                )}
                {data.manager ? (
                  <>
                    <p>Approvals raise the shared workspace limit. Any change to this limit closes all other pending requests.</p>
                    {data.requests.length ? (
                      <ul>
                        {data.requests.map((r) => (
                          <li key={r.id}>
                            <div>
                              <b dir="auto">{name(r.by)}</b> · {displayBytes(r.wanted)}
                              <p>
                                {reasons[r.reason]} · Expires {when(r.expires)}
                              </p>
                            </div>
                            <Button
                              size="sm"
                              disabled={busy}
                              onClick={() => {
                                review(r);
                                fail("");
                                announce("");
                              }}
                            >
                              Review
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>No pending storage requests.</p>
                    )}
                    {data.more && <p>Showing the first {data.requests.length} requests by expiry. More will appear after review.</p>}
                  </>
                ) : eligible ? (
                  <>
                    <label>
                      Requested total in GiB
                      <Input
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min="0"
                        max={data.ceiling / GiB}
                        value={value}
                        onChange={(e) => set(e.target.value)}
                        disabled={busy}
                        aria-invalid={!!value && !valid}
                        placeholder={"Up to " + data.ceiling / GiB}
                      />
                    </label>
                    {value && !valid && <p role="alert">Choose a total above the current limit and within the workspace maximum.</p>}
                    <label>
                      What is the space for?
                      <Select value={reason} onValueChange={(nextValue) => select(nextValue as StorageNeed)} disabled={busy}>
                        {Object.entries(reasons).map(([k, text]) => (
                          <option key={k} value={k}>
                            {text}
                          </option>
                        ))}
                      </Select>
                    </label>
                    {valid && <Compare usage={usage} prior={data.current} wanted={bytes} />}
                    <p>
                      Managers see your name, the requested total and this reason. Your filenames stay private. Requests expire after seven
                      days.
                    </p>
                  </>
                ) : mine?.state === "pending" ? (
                  <p>Return here for the decision or check the Files inbox.</p>
                ) : (
                  <p>
                    This workspace already has its maximum storage limit. Ask a manager to review library budgets or use Storage to clear
                    space.
                  </p>
                )}
                <div>
                  <InlineAction
                    type="button"
                    className="files-link"
                    disabled={busy}
                    onClick={() => {
                      info.reload();
                      reload();
                      fail("");
                      announce("");
                    }}
                  >
                    Refresh requests
                  </InlineAction>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
