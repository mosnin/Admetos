import { ExternalLink as JigExternalLink } from "@orbit/core/icons";
import { RowAction, InlineAction } from "../../components/actions";
import { useEffect, useState } from "react";
import type { LinkedDetails } from "@admetos/contracts";
import { useShell } from "../../shell";
import { Button, Input, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import "./linked.css";

function useActor() {
  const { viewer } = useShell();
  return { workspace: viewer?.workspace.id ?? "", person: viewer?.person.id ?? "" };
}
function Card({ target }: { target: LinkedDetails }) {
  return (
    <div className="linked-card">
      <JigExternalLink aria-hidden size={22} />
      <div>
        <strong dir="auto">{target.name}</strong>
        <p>
          <b>{target.provider}</b> · {target.kind}
        </p>
        <p>{target.origin}</p>
      </div>
    </div>
  );
}
export function LinkRecord({
  location,
  initial = "",
  close,
  added,
}: {
  location: string;
  initial?: string;
  close: () => void;
  added: () => void;
}) {
  const [reference, set] = useState(initial),
    [review, show] = useState<LinkedDetails>();
  const [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const actor = useActor(),
    client = useClient();
  const next = async () => {
    if (!reference.trim() || busy) return;
    wait(true);
    fail("");
    try {
      if (!review) show(await client.files({ op: "previewLinked", actor, location, reference }));
      else {
        await client.files({ op: "pinLinked", actor, location, reference, proof: review.proof });
        added();
      }
    } catch {
      show(undefined);
      fail("Check the link, your access and the connected app. The original may have changed or the app may be disconnected.");
    } finally {
      wait(false);
    }
  };
  return (
    <Modal
      title={review ? "Confirm app shortcut" : "Add app shortcut"}
      open
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          {review && (
            <Button disabled={busy} onClick={() => show(undefined)}>
              Edit link
            </Button>
          )}
          <Button variant="primary" disabled={!reference.trim()} loading={busy} onClick={() => void next()}>
            {review ? "Add shortcut" : "Check link"}
          </Button>
        </>
      }
    >
      <div className="files-form-stack">
        {review ? (
          <>
            <Card target={review} />
            <p>
              The original stays in {review.provider}. Only you see this shortcut, even in a shared folder. It won’t use file storage or give
              anyone access.
            </p>
          </>
        ) : (
          <>
            <label>
              Admetos link or record URN
              <Input
                autoFocus
                placeholder="urn:admetos:notes:paper:123"
                maxLength={2048}
                value={reference}
                disabled={busy}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void next();
                  }
                }}
                onChange={(e) => {
                  set(e.target.value);
                  fail("");
                }}
              />
            </label>
            <p>Paste a record link from an installed Admetos app. Files checks the app and your access before showing its title.</p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

type Entry = { id: string; target?: LinkedDetails };
export function LinkedItems({ location, tick, changed }: { location?: string; tick: number; changed: () => void }) {
  const [pages, turn] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const list = useResource(
    "files:linked:" + location + ":" + cursor,
    (c) => c.files({ op: "linkedItems", ...(location ? { location } : {}), ...(cursor ? { cursor } : {}) }),
    "fresh",
  );
  const actor = useActor(),
    client = useClient();
  const [choice, review] = useState<Entry>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const reloadLinks = list.reload;
  useEffect(() => {
    const update = () => reloadLinks();
    window.addEventListener("focus", update);
    if (tick) reloadLinks();
    return () => window.removeEventListener("focus", update);
  }, [tick, reloadLinks]);
  const entries = list.error ? [] : (list.data?.items ?? []);
  const current = entries.find((v) => v.id === choice?.id);
  const trusted = current?.target && choice?.target?.proof === current.target.proof ? current.target : undefined;
  const close = () => {
    review(undefined);
    fail("");
  };
  const remove = async () => {
    if (busy || !choice) return;
    wait(true);
    fail("");
    try {
      await client.files({ op: "removeLinked", actor, id: choice.id });
      close();
      turn([]);
      list.reload();
      changed();
    } catch {
      fail("Couldn’t remove this shortcut. Please try again.");
    } finally {
      wait(false);
    }
  };
  async function open() {
    if (busy || !trusted || !choice) return;
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      fail("Allow this site to open a tab for the linked item.");
      return;
    }
    tab.opener = null;
    wait(true);
    fail("");
    try {
      const result = await client.files({ op: "openLinked", actor, id: choice.id, proof: trusted.proof });
      const url = new URL(result.url);
      if (url.protocol !== "https:" || url.origin !== trusted.origin || url.username || url.password) throw new Error();
      tab.location.replace(url.href);
      close();
    } catch {
      tab.close();
      list.reload();
      fail("This item changed or is unavailable. Check your access before opening it again.");
    } finally {
      wait(false);
    }
  }
  if (location && !choice && !entries.length && !pages.length) return null;
  return (
    <section className="files-linked" aria-label="Linked items">
      {location && <h3>From other apps</h3>}
      <div className="linked-gallery">
        {entries.map((entry) => (
          <RowAction
            key={entry.id}
            type="button"
            onClick={() => {
              fail("");
              review(entry);
            }}
          >
            <JigExternalLink aria-hidden size={16} />
            <span>
              <strong dir="auto">{entry.target?.name ?? "Item unavailable"}</strong>
              <small>{entry.target ? entry.target.provider + " · " + entry.target.kind : "Check or remove shortcut"}</small>
            </span>
          </RowAction>
        ))}
      </div>
      {!entries.length &&
        (list.error ? (
          <p role="alert">
            Couldn’t check linked items.{" "}
            <InlineAction className="files-link" onClick={list.reload}>
              Retry
            </InlineAction>
          </p>
        ) : list.data ? (
          <p>To link a record from a connected app, choose New → Add app shortcut.</p>
        ) : (
          !location && <p role="status">Checking app access…</p>
        ))}
      {(!!pages.length || !!list.data?.cursor) && (
        <div className="files-form-footer">
          <Button size="sm" disabled={!pages.length} onClick={() => turn(pages.slice(0, -1))}>
            Previous shortcuts
          </Button>
          <Button size="sm" disabled={!list.data?.cursor} onClick={() => list.data?.cursor && turn([...pages, list.data.cursor])}>
            More shortcuts
          </Button>
        </div>
      )}
      {choice && (
        <Modal
          title={trusted ? "Open in " + trusted.provider + "?" : "App shortcut"}
          open
          onClose={() => {
            if (!busy) close();
          }}
          footer={
            <>
              <Button disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button disabled={busy} onClick={() => void remove()}>
                Remove shortcut
              </Button>
              {trusted && (
                <Button loading={busy} variant="primary" onClick={() => void open()}>
                  Open in {trusted.provider}
                </Button>
              )}
            </>
          }
        >
          <div className="files-form-stack">
            {trusted ? (
              <>
                <Card target={trusted} />
                <p>The original opens in a new tab. {trusted.provider} controls access. Removing the shortcut leaves the original in place.</p>
              </>
            ) : (
              <p>The record is unavailable or has changed. You can remove the shortcut without changing the original.</p>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
    </section>
  );
}
