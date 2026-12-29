import { useEffect, useRef, useState, type RefObject } from "react";
import type { Coeditor, CoeditPlace } from "@admetos/contracts";
import { Button, Modal, ERROR_COPY } from "../../../components/ui";
import { ClientError } from "../../../client/port";
import { useClient, useResource } from "../../../lib/data";
import type { Draft } from "../draft";
import { OfficeChannel, peerColor, baseTag, ended, type SharedEditor, type CoeditState } from "./channel";
import "./controls.css";

const status = {
  joining: "Catching up with other editors…",
  online: "Synced with editors",
  offline: "Reconnecting · Keep this tab open",
  saving: "Saving shared changes…",
  publishing: "An editor is saving a version…",
  closed: "Session ended. Keep your draft or save a separate copy.",
  changed: "A newer version is available. Reopen the file or keep this copy.",
  denied: "Your editing access ended.",
  invalid: "Changes couldn’t be merged safely. Your local view is intact.",
  full: "Session limit reached. Save a separate copy to keep this work.",
};
function where(p?: CoeditPlace) {
  if (!p || p.kind === "document") return "";
  if (p.kind === "presentation") return "Slide " + (p.page + 1) + (p.layer === undefined ? "" : " · Object " + (p.layer + 1));
  const letter = (n: number) => String.fromCharCode(65 + (n % 26));
  return "Sheet " + (p.sheet + 1) + " · " + (p.column >= 26 ? letter(Math.floor(p.column / 26) - 1) : "") + letter(p.column) + (p.row + 1);
}
function Roster({ peers, names }: { peers: Coeditor[]; names: RefObject<Map<string, string>> }) {
  const members = useResource("members", (c) => c.members());
  useEffect(() => {
    for (const m of members.data?.members ?? []) names.current.set(m.id, m.name);
  }, [members.data, names]);
  return (
    <div className="files-coedit-people" aria-label="Other editors">
      {!peers.length && <span>Only you here</span>}
      {peers.map((p) => {
        const name = members.data?.members.find((m) => m.id === p.user)?.name ?? "Editor",
          position = where(p.place);
        return (
          <span key={p.tab} title={[name, position].filter(Boolean).join(" · ")}>
            <i style={{ background: peerColor(p.tab) }} />
            <bdi>{name}</bdi>
            {position && <small>{position}</small>}
            {p.pending && <small>Editing</small>}
          </span>
        );
      })}
    </div>
  );
}

export function useTogether(
  draft: Draft,
  editor: SharedEditor,
  serialize: () => string,
  clean: boolean,
  busy: boolean,
  online: boolean,
  fail: (s: string) => void,
) {
  const client = useClient();
  const names = useRef(new Map<string, string>());
  const active = useRef(true);
  const channel = useRef<OfficeChannel | undefined>(undefined);
  const [session, show] = useState<CoeditState>();
  const [prompt, ask] = useState<"join" | "copy" | "review" | number>();
  const [starting, wait] = useState(false);
  const item = draft.item;
  const eligible = !!(
    item?.versionId &&
    !item.readOnly &&
    !draft.recovery &&
    !draft.imported &&
    !draft.derived &&
    (draft.writer?.kind === "native" || draft.deck?.kind === "native" || draft.book?.kind === "native")
  );
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      channel.current?.close();
    };
  }, []);
  const leave = () => {
    channel.current?.close();
    channel.current = undefined;
    show(undefined);
    ask(undefined);
  };
  const start = async () => {
    if (!eligible || !item?.versionId || !clean || busy || starting || session) return;
    wait(true);
    fail("");
    ask(undefined);
    try {
      const ref = { id: item.id, version: item.versionId },
        base = await baseTag(serialize());
      const joined = await client.files({ op: "coJoin", ...ref, kind: editor.kind, base });
      if (!active.current) {
        void client.files({ op: "coLeave", ...ref, ticket: joined.ticket }).catch(() => {});
        return;
      }
      const live = new OfficeChannel(client, ref, joined, editor, show, (id) => names.current.get(id) ?? "Editor");
      channel.current = live;
      live.start();
    } catch (e) {
      if (!active.current) return;
      leave();
      fail(
        e instanceof ClientError
          ? e.code === "conflict"
            ? "The file or session changed. Reopen this version before joining."
            : ERROR_COPY[e.code]
          : "Couldn’t join. You can still edit privately.",
      );
    } finally {
      if (active.current) wait(false);
    }
  };
  const dispute = session?.dispute;
  const canPublish =
    !session || (session.phase === "online" && session.at > 0 && !session.local && !dispute && !session.peers.some((p) => p.pending));
  const disabled = starting || (!!session && (!!dispute || ["denied", "saving", "publishing", "joining"].includes(session.phase)));
  const denied = session?.phase === "denied";
  const trigger =
    eligible && !session && clean ? (
      <Button size="sm" disabled={busy || starting || !online} onClick={() => ask("join")}>
        {starting ? "Joining…" : "Edit together"}
      </Button>
    ) : null;
  const strip = session && (
    <div className="files-coedit" data-error={ended(session) || !!dispute} data-state={session.phase}>
      <span role="status">
        {dispute
          ? "Changes need review"
          : session.phase === "online"
            ? (session.warning ?? (session.local ? "Syncing changes…" : status.online))
            : status[session.phase]}
      </span>
      {dispute && (
        <Button size="sm" onClick={() => ask("review")}>
          Review changes
        </Button>
      )}
      {!ended(session) && <Roster peers={session.peers} names={names} />}
    </div>
  );
  function dialogs(save: (n: number) => void, copy: () => void, canSave: boolean) {
    const fork = () => {
      leave();
      copy();
    };
    const choose = (keep: boolean) => {
      channel.current?.choose(keep);
      ask(undefined);
    };
    const close = () => ask(undefined);
    if (prompt === "join")
      return (
        <Modal
          open
          title="Edit together?"
          onClose={close}
          footer={
            <>
              <Button onClick={close}>Stay private</Button>
              <Button variant="primary" disabled={!clean || !online || busy} onClick={() => void start()}>
                Join session
              </Button>
            </>
          }
        >
          Other editors who join this version can see your name, position and unsaved edits, including the edit history of this session.
          Anyone in the session can save a version for everyone.
          <p>Files keeps a recovery draft for you. Save a version before the last editor leaves. Your private drafts stay private.</p>
          {editor.kind !== "document" && (
            <p>
              Changes to different {editor.kind === "workbook" ? "cells" : "objects"} merge automatically. Undo starts over when shared
              changes arrive.
            </p>
          )}
        </Modal>
      );
    if (prompt === "copy" && session && !denied)
      return (
        <Modal
          open
          title="Leave and save a copy?"
          onClose={close}
          footer={
            <>
              <Button onClick={close}>Cancel</Button>
              <Button variant="primary" onClick={fork}>
                Continue with a copy
              </Button>
            </>
          }
        >
          Take the contents currently visible in this tab to a separate file. Edits already shared will remain available to others while the
          session is open.
        </Modal>
      );
    if (prompt === "review" && dispute)
      return (
        <Modal
          open
          title="Review overlapping edits"
          onClose={close}
          footer={
            <>
              <Button onClick={fork}>Save a copy instead</Button>
              {dispute.canKeep && <Button onClick={() => choose(true)}>Keep mine</Button>}
              <Button variant="primary" onClick={() => choose(false)}>
                Use shared changes
              </Button>
            </>
          }
        >
          <p>
            {dispute.canKeep
              ? "Choose which changes to use where the edits overlap. Both sets of independent changes will be kept."
              : "These edits can’t be combined safely. Use the shared version or leave with a copy of your work."}
          </p>
          <div className="files-coedit-review">
            {dispute.sample.map((s, i) => (
              <section key={i}>
                <strong>{s.label}</strong>
                <div>
                  <span>Mine</span>
                  <bdi>{s.mine}</bdi>
                </div>
                <div>
                  <span>Shared</span>
                  <bdi>{s.shared}</bdi>
                </div>
              </section>
            ))}
          </div>
          {dispute.count > dispute.sample.length && (
            <p>Your choice applies to all {dispute.count} overlapping edits, including those outside this preview.</p>
          )}
        </Modal>
      );
    if (typeof prompt === "number" && session && !ended(session)) {
      const fresh = prompt === session.at && canSave && canPublish;
      return (
        <Modal
          open
          title="Save shared changes?"
          onClose={close}
          footer={
            <>
              <Button onClick={close}>Back to editor</Button>
              <Button
                variant="primary"
                disabled={!fresh}
                onClick={() => {
                  close();
                  save(prompt);
                }}
              >
                Save for everyone
              </Button>
            </>
          }
        >
          {fresh
            ? "Save the current shared contents as a new version. This ends the session. Other editors can keep any unsynced work in a separate copy."
            : "Changes arrived or are still syncing. Review the latest contents before saving."}
        </Modal>
      );
    }
    return null;
  }
  return { channel, session, disabled, denied, starting, canPublish, trigger, strip, dialogs, ask };
}
