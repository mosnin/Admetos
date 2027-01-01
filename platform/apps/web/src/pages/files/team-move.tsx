import { Link2 as JigLink2, Users as JigUsers, WorkspaceHardDrive as JigWorkspaceHardDrive } from "@orbit/core/icons";
import { useEffect, useRef, useState } from "react";
import type { TeamMoveReview } from "@admetos/contracts";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { Button, CheckField, Modal, Select } from "../../components/ui";
import { useClient } from "../../lib/data";
import { displayBytes } from "./formats";
import { useOrganizer } from "./organizer";
import { SymbolIcon } from "./symbol";
import "./team-move.css";

const units = (count: number, one: string, many = one + "s") => count.toLocaleString() + " " + (count === 1 ? one : many);
const problem = (e: unknown, confirm = false) => {
  if (e instanceof ClientError) {
    switch (e.code) {
      case "full":
        return "There isn’t enough room in that library. Check storage or choose another team.";
      case "preserved":
        return "A preservation hold protects part of this selection.";
      case "forbidden":
      case "not_found":
        return "Choose an item in your own private space and a team where you can edit. Sharing rules can also restrict transfers.";
      case "invalid":
      case "too_large":
        return "Choose a smaller folder. One transfer can include up to 500 items and 1,000 grants.";
      case "conflict":
        return confirm
          ? "The review expired or something changed. Check the current team, access and storage before moving."
          : "Finish uploads and reviews first. Check for locked, unverified or trashed items and limited folders.";
    }
  }
  return confirm
    ? "Couldn’t verify the move. Check the destination before trying again."
    : "Couldn’t check this transfer. Try again when you’re online.";
};

function Summary({ plan, name }: { plan: TeamMoveReview; name: string }) {
  const outside = plan.links + plan.endLinks;
  const devices = plan.desktops + plan.syncs;
  const remaining = plan.available;
  const details = [
    plan.direct && units(plan.direct, "direct grant"),
    outside && units(outside, "link or upload request", "links or upload requests"),
    plan.invitations && units(plan.invitations, "guest invitation"),
    plan.applications && units(plan.applications, "app grant"),
    devices && units(devices, "device connection"),
    plan.offers && units(plan.offers, "transfer offer"),
    plan.requests && units(plan.requests, "access request"),
  ].filter(Boolean);
  return (
    <>
      <div className="team-move-route">
        <span>
          <SymbolIcon name={plan.folder ? "folder" : "file"} size={22} />
        </span>
        <div>
          <strong dir="auto">{plan.name}</strong>
          <p>
            {[
              units(plan.files, "file"),
              plan.folders && units(plan.folders, "folder"),
              units(plan.versions, "version"),
              displayBytes(plan.historyBytes),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </div>
      <section>
        <h3>
          <JigUsers aria-hidden size={18} />
          Who can open it
        </h3>
        <p>
          The workspace keeps ownership. Management passes to <b dir="auto">{name}</b> and workspace administrators. Team members can see
          all versions.
        </p>
        <p className="team-move-caption">
          {units(plan.members, "team member")} · Your role will be {plan.role === "manager" ? "workspace manager" : plan.role}.
        </p>
        {plan.members > 0 && Object.keys(plan.roles).length > 0 && (
          <p className="team-move-roles">
            {Object.entries(plan.roles).map(([role, count]) => (
              <span key={role}>{units(count, role)}</span>
            ))}
          </p>
        )}
      </section>
      <section>
        <h3>
          <JigLink2 aria-hidden size={18} />
          Links and permissions
        </h3>
        <p>File IDs and revision links stay the same. Only people with access in the new library can open them.</p>
        {!!plan.inherited && (
          <p>{units(plan.inherited, "permission from parent folders", "permissions from parent folders")} will stop applying.</p>
        )}
        {details.length > 0 && (
          <p className="team-move-end">This ends {details.join(", ")}. Existing local copies can remain on devices.</p>
        )}
        {!!plan.memory && <p>{units(plan.memory, "remembered folder")} will stop syncing with Stored.</p>}
        {plan.inheritedLock && <p>Only managers can change sharing after this move.</p>}
      </section>
      <section>
        <h3>
          <JigWorkspaceHardDrive aria-hidden size={18} />
          Storage
        </h3>
        <p>
          {displayBytes(plan.addedBytes)} added to this library{remaining !== null && " · " + displayBytes(remaining) + " available"}. Total
          account usage stays the same.
        </p>
        {plan.ceiling !== null && plan.ceiling > 0 && (
          <progress
            aria-label="Team storage after move"
            value={Math.min(plan.ceiling, plan.ceiling - (remaining ?? 0) + plan.addedBytes)}
            max={plan.ceiling}
          />
        )}
        {!plan.fits && (
          <p role="alert">
            This library needs {displayBytes(plan.addedBytes - (remaining ?? 0))} more space. Choose a different team or ask a workspace
            manager to adjust its limit.
          </p>
        )}
      </section>
    </>
  );
}

export default function TeamMove({ item }: { item: DriveItem }) {
  const client = useClient(),
    org = useOrganizer();
  const choices = org.destinations;
  const [team, choose] = useState(choices.length === 1 ? choices[0]!.id : "");
  const chosen = choices.find((t) => t.id === team);
  const [plan, review] = useState<TeamMoveReview>();
  const [again, repeat] = useState(0);
  const [consent, agree] = useState(false);
  const [busy, wait] = useState(false);
  const [error, show] = useState("");
  const committing = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const visible = plan?.id === item.id && plan.team === team && !!chosen ? plan : undefined;
  const [moveContext, setMoveContext] = useState({ again, team, client, id: item.id });
  if (moveContext.again !== again || moveContext.team !== team || moveContext.client !== client || moveContext.id !== item.id) {
    setMoveContext({ again, team, client, id: item.id });
    agree(false);
    show("");
    review(undefined);
  }
  useEffect(() => {
    if (!team) return;
    let live = true;
    void client
      .files({ op: "teamMoveReview", id: item.id, team })
      .then((r) => {
        if (live && r.id === item.id && r.team === team) review(r);
      })
      .catch((e) => {
        if (live) show(problem(e));
      });
    return () => {
      live = false;
    };
  }, [again, team, client, item.id]);
  const close = () => org.transfer(undefined);
  const confirm = async () => {
    if (!visible?.fits || !consent || !chosen || committing.current) return;
    committing.current = true;
    wait(true);
    try {
      const result = await client.files({
        op: "teamMove",
        id: visible.id,
        team: visible.team,
        expires: visible.expires,
        proof: visible.proof,
        endsExistingShares: true,
      });
      if (result.id !== visible.id || result.team !== chosen.id) throw new Error("Unconfirmed transfer");
      org.commands.refresh();
      if (!mounted.current) return;
      close();
      org.visit({ view: "home", space: ("team:" + chosen.id) as `team:${string}` });
      org.commands.setStatus({ text: "Moved to " + chosen.name });
    } catch (e) {
      org.commands.refresh();
      if (!mounted.current) return;
      agree(false);
      review(undefined);
      show(problem(e, true));
    } finally {
      committing.current = false;
      if (mounted.current) wait(false);
    }
  };
  return (
    <Modal
      open
      title="Move to team library"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>{busy ? "Close" : "Cancel"}</Button>
          {error ? (
            <Button onClick={() => repeat((n) => n + 1)} disabled={!chosen}>
              Review again
            </Button>
          ) : (
            <Button variant="primary" loading={busy} disabled={!visible?.fits || !consent} onClick={() => void confirm()}>
              Move to team
            </Button>
          )}
        </>
      }
    >
      <div className="files-team-move">
        <label className="team-move-team">
          Team library
          <Select
            disabled={busy}
            value={team}
            onValueChange={(nextValue) => {
              review(undefined);
              agree(false);
              choose(nextValue);
            }}
          >
            <option value="">Choose a team</option>
            {choices.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </label>
        {!chosen && !error && (
          <p>
            Choose where to move <strong dir="auto">{item.name}</strong>. Review the change before anyone gains access.
          </p>
        )}
        {chosen && !visible && !error && <p role="status">Checking access, versions and storage…</p>}
        {!!error && <p role="alert">{error}</p>}
        {visible && chosen && (
          <>
            <Summary plan={visible} name={chosen.name} />
            {visible.fits && (
              <CheckField className="team-move-approval" checked={consent} disabled={busy} onChange={(e) => agree(e.target.checked)} label={<><span>I understand the access changes. This move can’t be undone.</span></>} />
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
