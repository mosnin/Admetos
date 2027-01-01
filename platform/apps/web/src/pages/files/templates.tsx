import { ExternalLink as JigExternalLink } from "@orbit/core/icons";
import { RowAction, InlineAction } from "../../components/actions";
import { useState } from "react";
import type { ProductReplies } from "@admetos/contracts";
import type { DrivePlace } from "../../client/types";
import { useShell } from "../../shell";
import { useClient, useResource } from "../../lib/data";
import { Modal, Input, Button } from "../../components/ui";
import type { Draft } from "./draft";
import { SymbolIcon } from "./symbol";
import "./templates.css";

import { starters } from "./starters";
type Entry = ProductReplies["templateCatalog"][number];
export default function Templates({
  here,
  name,
  draft,
  close,
}: {
  here: DrivePlace;
  name: string;
  draft: (d: Draft) => void;
  close: () => void;
}) {
  const { viewer } = useShell(),
    client = useClient();
  const catalog = useResource("files:template-catalog", (c) => c.files({ op: "templateCatalog" }), "fresh");
  const [review, select] = useState<Entry>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [query, search] = useState("");
  const filter = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase());
  const local = starters.filter((v) => filter(v.name + " " + v.summary + " " + v.source.name));
  const more = catalog.data?.filter(({ template: t }) => filter([t.name, t.label, t.start.kind, t.start.purpose].join(" "))) ?? [];
  const t = review?.template;
  const start = async () => {
    if (!t || !review || busy || !viewer) return;
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      fail("Allow a new tab to open the app.");
      return;
    }
    tab.opener = null;
    wait(true);
    fail("");
    try {
      const value = await client.files({
        op: "startTemplate",
        actor: { person: viewer.person.id, workspace: viewer.workspace.id },
        ...review,
        ...here,
      });
      if (tab.closed || value.url !== t.start.url || new URL(value.url).protocol !== "https:" || !/^tpl_[a-zA-Z0-9]{24}$/.test(value.ticket))
        throw Error();
      tab.location.replace(value.url + "#admetosTemplate=" + t.action + "." + value.ticket);
      close();
    } catch (e) {
      tab.close();
      fail(e instanceof Error && e.message ? e.message.slice(0, 180) : "Check your folder access and the app connection.");
      wait(false);
    }
  };
  return (
    <Modal
      open
      wide={!review}
      title={t?.label ?? "Templates and forms"}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button
            disabled={busy}
            onClick={() => {
              if (t) {
                select(undefined);
                fail("");
              } else close();
            }}
          >
            {t ? "Back" : "Cancel"}
          </Button>
          {t && (
            <Button variant="primary" loading={busy} onClick={() => void start()}>
              Open in {t.name}
            </Button>
          )}
        </>
      }
    >
      <div className="files-templates files-form-stack">
        {t ? (
          <>
            <div className="files-template-provider">
              <JigExternalLink aria-hidden size={25} />
              <div>
                <strong>{t.name}</strong>
                <p>{new URL(t.start.url).origin}</p>
              </div>
            </div>
            <p dir="auto">{t.start.purpose}</p>
            <h3>
              Suggested folder · <bdi>{name}</bdi>
            </h3>
            <p>
              This opens a separate tab with a two-hour return code. The app gets no file or folder access. When you save, you can check the
              audience or change the destination.
            </p>
            {t.start.kind === "form" && (
              <p>Responses stay with {t.name}. Files keeps a shortcut to them in the saved file’s details, visible only to you.</p>
            )}
            {error && <p role="alert">{error}</p>}
          </>
        ) : (
          <>
            <Input
              aria-label="Search templates"
              type="search"
              autoFocus
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder="Search templates and forms"
            />
            {local.length > 0 && (
              <>
                <h3>
                  Start in <bdi>{name}</bdi>
                </h3>
                <div className="files-template-grid">
                  {local.map((v) => (
                    <RowAction type="button" key={v.name} onClick={() => draft(structuredClone(v.source))} data-sheet={v.source.mode === "table"}>
                      <SymbolIcon name={v.source.mode === "table" ? "grid" : "file"} size={24} />
                      <strong>{v.name}</strong>
                      <small>
                        {v.source.mode === "table" ? "CSV" : "Markdown"} · {v.summary}
                      </small>
                    </RowAction>
                  ))}
                </div>
              </>
            )}
            {more.length > 0 && (
              <>
                <h3>From installed apps</h3>
                <div className="files-template-grid">
                  {more.map((entry) => (
                    <RowAction type="button" key={entry.template.app + ":" + entry.template.action} onClick={() => select(entry)}>
                      <JigExternalLink aria-hidden size={22} />
                      <strong>{entry.template.label}</strong>
                      <small>
                        {entry.template.name} · {entry.template.start.kind === "form" ? "Form" : "Template"}
                      </small>
                    </RowAction>
                  ))}
                </div>
              </>
            )}
            {catalog.error ? (
              <InlineAction type="button" className="files-link" onClick={catalog.reload}>
                Retry loading installed templates
              </InlineAction>
            ) : !catalog.data ? (
              <p role="status">Checking installed apps…</p>
            ) : !more.length && !local.length ? (
              <p role="status">No matching templates or forms.</p>
            ) : (
              !catalog.data.length && !query && <p>Forms and additional templates appear here when an installed app offers them.</p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
