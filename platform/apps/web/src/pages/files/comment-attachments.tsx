import { FileText as JigFileText } from "@orbit/core/icons";
import { InlineAction } from "../../components/actions";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import type { Who } from "../../client/collab";
import { Button, CheckField, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import { mayAllowEditLinks, ShareSheet } from "./actions/share-sheet";
import { ChooseFromFiles, FileCard } from "./embedded";
import type { Attachment, FileLink } from "./attachments";
import { commentLimit, DiscussionError, inspectComment, linkedBody, type CommentCheck } from "./comment-links";
import "./comment-attachments.css";

/** Checking access also resolves the card's name and thumbnail. Only keep
 * that data mounted while the actual comment is in view. */
export function CommentCards({ links }: { links: FileLink[] }) {
  const container = useRef<HTMLDivElement>(null);
  const [visible, set] = useState(false);
  useEffect(() => {
    if (!container.current || typeof IntersectionObserver === "undefined") {
      set(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => set(entries.some((entry) => entry.isIntersecting)), { rootMargin: "50px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={container} style={{ minHeight: links.length * 98 }} className="files-comment-cards" aria-label="Linked files" role="group">
      {visible ? links.map((link, i) => <FileCard key={i} file={link} />) : <span>Linked files · {links.length}</span>}
    </div>
  );
}
type Review = { body: string; directory: Who[]; host: string };
type Props = {
  files: Attachment[];
  onChange: (files: Attachment[]) => void;
  close: () => void;
  plan?: Review;
  post: (body: string) => Promise<void>;
};
export default function CommentAttachments({ files, onChange, close, plan, post }: Props) {
  if (!plan)
    return (
      <ChooseFromFiles
        limit={commentLimit}
        picked={files}
        onClose={close}
        onChoose={(next) => {
          onChange(next);
          close();
        }}
      />
    );
  return <ReviewLinks files={files} onChange={onChange} close={close} plan={plan} post={post} />;
}

function ReviewLinks({ files, onChange, close, plan, post }: Props & { plan: Review }) {
  const { viewer } = useShell();
  const [actor] = useState(() => ({ workspace: viewer?.workspace.id ?? "", person: viewer?.person.id ?? "" }));
  const client = useClient();
  const [check, report] = useState<CommentCheck>();
  const [error, fail] = useState("");
  const [change, explain] = useState("");
  const [busy, wait] = useState(false);
  const [share, choose] = useState<{ entry: Attachment; recipient: Who }>();
  const [tick, retry] = useState(0);
  const usage = useResource("files:comment-usage", (c) => c.driveUsage());
  const mounted = useRef(false);
  const read = () => inspectComment(client, plan.host, plan.body, files, plan.directory, actor);
  const problem = (e: unknown) =>
    fail(e instanceof DiscussionError ? e.message : "Couldn’t verify a file or its permissions. Check access and try again.");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Freeze the chosen IDs and source revisions while reviewing. A switch
  // between latest and exact version only changes how the URL is built.
  const inspect = useEffectEvent(read);
  const [reviewState, setReviewState] = useState({ tick, share, client, plan });
  if (reviewState.tick !== tick || reviewState.share !== share || reviewState.client !== client || reviewState.plan !== plan) {
    setReviewState({ tick, share, client, plan });
    report(undefined);
    fail("");
    explain("");
  }
  useEffect(() => {
    if (share) return;
    let current = true;
    void inspect().then(
      (result) => {
        if (current) report(result);
      },
      (e) => {
        if (current) problem(e);
      },
    );
    return () => {
      current = false;
    };
  }, [tick, share, client, plan]);
  const confirm = async () => {
    if (busy || !check || share) return;
    wait(true);
    fail("");
    explain("");
    try {
      const text = linkedBody(plan.body, actor.workspace, files);
      const current = await read();
      if (!mounted.current) return;
      if (JSON.stringify(current) !== JSON.stringify(check)) {
        report(current);
        explain("Access changed. Check the updated list before you post.");
        return;
      }
      await post(text);
    } catch (e) {
      if (mounted.current) problem(e);
    } finally {
      if (mounted.current) wait(false);
    }
  };
  if (share && viewer)
    return (
      <ShareSheet
        item={share.entry.item}
        recipient={share.recipient}
        solo={viewer.workspace.personal}
        manager={mayAllowEditLinks(viewer.workspace.role)}
        workspace={viewer.workspace.name}
        editLinks={!!usage.data?.editLinks}
        onEditLinks={usage.reload}
        onChange={() => retry((n) => n + 1)}
        onClose={() => choose(undefined)}
      />
    );
  const unsafe =
    check &&
    (check.unchecked > 0 || check.people.some((p) => p.room !== "open") || check.files.some((f) => f.access.some((a) => a !== "open")));
  return (
    <Modal
      open
      title="Review file links"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Back
          </Button>
          <Button variant="primary" disabled={!check || !!error} loading={busy} onClick={() => void confirm()}>
            {unsafe ? "Post links anyway" : "Post with links"}
          </Button>
        </>
      }
    >
      <div className="files-comment-links">
        <p>
          Everyone in this discussion can see the links. Only people with access can open each file. Posting leaves permissions unchanged.
        </p>
        {error ? (
          <div role="alert">
            {error}{" "}
            <InlineAction className="files-link" type="button" onClick={() => retry((n) => n + 1)}>
              Check again
            </InlineAction>
          </div>
        ) : !check ? (
          <p role="status">Checking files and mentions…</p>
        ) : (
          <>
            {change && <p role="alert">{change}</p>}
            {check.unchecked > 0 && (
              <p>
                Couldn’t verify {check.unchecked} other {check.unchecked === 1 ? "mention" : "mentions"}. Access checks cover up to four
                recognized mentions.
              </p>
            )}
            {files.map((entry, i) => {
              const result = check.files[i]!;
              const { item, pin } = entry;
              return (
                <section key={item.id}>
                  <div>
                    <JigFileText aria-hidden />
                    <strong>{item.name}</strong>
                    <small>v{result.version}</small>
                  </div>
                  <CheckField checked={pin}
                      disabled={busy}
                      onChange={(e) => onChange(files.map((f) => (f === entry ? { ...f, pin: e.target.checked } : f)))} label={<>Link this version of <span className="sr-only">{item.name}</span>
                    <span aria-hidden="true">the file</span></>} />
                  <small>{pin ? "Opens only this revision while it remains in history." : "The link follows future versions."}</small>
                  {check.people.map(({ who, room }, n) => {
                    const access = result.access[n];
                    return (
                      <div key={who.id} className="files-comment-person">
                        <span>
                          <b>{who.name}</b>
                          <small>
                            {room === "none"
                              ? "Can’t see this discussion"
                              : room === "unknown"
                                ? "Discussion access unknown"
                                : access === "open"
                                  ? "Can open this file"
                                  : access === "none"
                                    ? "Needs file access"
                                    : "Can’t verify file access"}
                          </small>
                        </span>
                        {room === "open" && access === "none" && result.canShare && (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => choose({ entry, recipient: who })}
                            aria-label={"Review sharing " + item.name + " with " + who.name}
                          >
                            Share…
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </section>
              );
            })}
            {unsafe && (
              <p>Some mentions may be unable to open these files. Changes you make in Share take effect even if you cancel this comment.</p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
