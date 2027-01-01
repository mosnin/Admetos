import { useDeadline } from "../expiry-field";
import { useState } from "react";
import type { HoldCase, HoldRights, HoldTerm } from "@admetos/contracts";
import { Button, CheckField, Select } from "../../../components/ui";
import { useClient } from "../../../lib/data";
import { Term, useCases, stamp } from "./tools";
type Hours = 1 | 8 | 24;
export function Permissions({ hold }: { hold: HoldCase }) {
  const { actor, people, busy, name, run, updated } = useCases(),
    client = useClient();
  const eligible = people.filter((m) => m.role !== "member" && m.id !== actor.person);
  const [user, choose] = useState(""),
    [hours, duration] = useState<Hours>(1);
  const [review, read] = useState(true),
    [download, allow] = useState(false),
    [audit, log] = useState(false),
    [consent, accept] = useState(false);
  const set = (user: string, permissions: HoldRights | null) =>
    run(async () => {
      const row = await client.files({ op: "caseGrant", actor, hold: hold.id, revision: hold.revision, user, hours, permissions });
      updated(row, permissions ? "Case permissions updated." : "Access revoked. Earlier export links are closed.");
    });
  return (
    <>
      <section>
        <h3>Reviewer access</h3>
        <p>Only another owner or administrator may receive temporary access. Updating their permissions closes any existing export links.</p>
        {hold.grants.map((g) => (
          <div key={g.user} className="files-case-bar">
            <div>
              <strong>{name(g.user)}</strong>
              <small>
                {[g.permissions.review && "Search", g.permissions.download && "Export", g.permissions.audit && "Activity"]
                  .filter(Boolean)
                  .join(" · ")}{" "}
                until {stamp(g.expires)}
              </small>
            </div>
            {g.user !== actor.person && (
              <Button disabled={busy} onClick={() => set(g.user, null)}>
                Revoke access
              </Button>
            )}
          </div>
        ))}
        {!hold.grants.length && <p>No current reviewers.</p>}
      </section>
      {!eligible.length ? (
        <p>No eligible managers found. Check your workspace directory.</p>
      ) : (
        <section>
          <div className="files-case-fields">
            <label>
              Reviewer
              <Select
                value={user}
                onValueChange={(nextValue) => {
                  choose(nextValue);
                  accept(false);
                }}
              >
                <option value="">Choose a manager</option>
                {eligible.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {m.email}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Access length
              <Select
                value={hours}
                onValueChange={(nextValue) => {
                  duration(Number(nextValue) as Hours);
                  accept(false);
                }}
              >
                <option value="1">1 hour</option>
                <option value="8">8 hours</option>
                <option value="24">24 hours</option>
              </Select>
            </label>
          </div>
          <CheckField className="files-case-line" checked={review}
              onChange={(e) => {
                read(e.target.checked);
                if (!e.target.checked) allow(false);
                accept(false);
              }} label="Search held versions and available text" />
          <CheckField className="files-case-line" disabled={!review}
              checked={download}
              onChange={(e) => {
                allow(e.target.checked);
                accept(false);
              }} label="Export original bytes and manifest" />
          <CheckField className="files-case-line" checked={audit}
              onChange={(e) => {
                log(e.target.checked);
                accept(false);
              }} label="Read case activity" />
          {download && (
            <CheckField className="files-case-line" checked={consent} onChange={(e) => accept(e.target.checked)} label={<>I authorize local copies. Revocation cannot
              recall saved exports.</>} />
          )}
          <Button
            disabled={busy || !user || (!review && !audit) || (download && !consent)}
            variant="primary"
            onClick={() => set(user, { review, download, audit })}
          >
            Save permissions
          </Button>
        </section>
      )}
    </>
  );
}
type Choice = "request" | "keep" | "release" | "extend";
export function Decisions({ hold }: { hold: HoldCase }) {
  const { actor, owner, name, busy, run, updated } = useCases(),
    client = useClient();
  const [days, change] = useState<HoldTerm>(365),
    [approve, confirm] = useState<Choice>();
  const now = useDeadline(hold.request ? Date.parse(hold.request.expires) : undefined);
  const request = hold.request && Date.parse(hold.request.expires) > now ? hold.request : undefined;
  const end = new Date(now + days * 86400000);
  const send = (action: Choice) =>
    run(async () => {
      const next = await client.files({
        op: "caseDecision",
        actor,
        hold: hold.id,
        revision: hold.revision,
        action,
        ...(action === "extend" ? { days } : {}),
      });
      confirm(undefined);
      updated(
        next,
        action === "release"
          ? "Hold released. Ordinary retention and any other active holds still apply."
          : action === "request"
            ? "Release requested. A different manager has 24 hours to approve."
            : action === "keep"
              ? "Release request withdrawn."
              : "Hold extended.",
      );
    });
  if (!owner && !request) return null;
  return (
    <section>
      <h3>{request ? "Early release requested" : "Retention period"}</h3>
      {request ? (
        <>
          <p>
            Requested by {name(request.by)}. A different manager may approve until {stamp(request.expires)}.
          </p>
          <div className="files-case-row">
            {owner && (
              <Button disabled={busy} onClick={() => send("keep")}>
                Keep hold
              </Button>
            )}
            {request.by !== actor.person && (
              <Button disabled={busy} onClick={() => confirm("release")}>
                Review release
              </Button>
            )}
          </div>
        </>
      ) : (
        owner && (
          <>
            <p>The hold ends automatically. An extension starts from today and must extend the current date.</p>
            <div className="files-case-bar">
              <Term
                days={days}
                change={(n) => {
                  change(n);
                  confirm(undefined);
                }}
              />
              <Button disabled={busy || end.getTime() <= Date.parse(hold.until)} onClick={() => confirm("extend")}>
                Extend hold
              </Button>
              <Button disabled={busy} onClick={() => confirm("request")}>
                Request release
              </Button>
            </div>
          </>
        )
      )}
      {approve && (
        <div className="files-case-check">
          <p>
            {approve === "extend"
              ? "Preserve all versions until " + stamp(end.toISOString()) + "?"
              : approve === "request"
                ? "Ask a different workspace manager to release this hold early?"
                : "Release this hold now? Expired trash and older versions may be permanently removed on the next cleanup."}
          </p>
          <div className="files-case-row">
            <Button disabled={busy} onClick={() => confirm(undefined)}>
              Cancel
            </Button>
            <Button disabled={busy} variant="primary" onClick={() => send(approve)}>
              {approve === "extend" ? "Confirm extension" : approve === "request" ? "Confirm request" : "Release hold"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
