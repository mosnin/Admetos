import { ExternalLink as JigExternalLink, X as JigX } from "@orbit/core/icons";
import { IconAction, RowAction, InlineAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import type { DriveItem } from "../../client/types";
import { Button, TextControl } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import { stamp } from "../../lib/format";
import { activityLine } from "./actions/history";
import { Author } from "./actions/author";
import { displayBytes, format } from "./formats";
import { IndexDetails } from "./inspection";
import { FileIntegrity } from "./verify-file";
import { SideReader } from "./side-reader";
import { Tile } from "./browser/tile";
import { Place } from "./place";
import { useOrganizer } from "./organizer";

const sources = {
  workspace: "Workspace members",
  team: "Team members",
  private: "Your private space",
  app: "App access",
  direct: "Direct access",
  folder: "Shared folder",
  group: "Workspace grant",
  teamGrant: "Team grant",
  teamFolder: "Team grant on a parent folder",
  archive: "Team archive",
  invite: "Invitation",
};
const roles = { none: "No access", viewer: "Can view", commenter: "Can comment", editor: "Can edit" };
export function Inspector({ d, onOpen }: { d: DriveItem; onOpen: (item: DriveItem) => void }) {
  const { closeDetails, sidePreview, inspectorTab: tab, showInspectorTab: show } = useOrganizer();
  const available = d.kind !== "folder" && !d.trashedAt && !!d.versionId;
  const [activeTitle, title] = useState<string>();
  const [draft, change] = useState<string>();
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (sidePreview !== "previous" && sidePreview !== "next") close.current?.focus({ preventScroll: true });
  }, [sidePreview]);
  return (
    <aside className="files-inspector" aria-label="Item details" data-preview={tab === "preview"}>
      <header>
        <h3 dir="auto">{tab === "preview" ? (activeTitle ?? "File preview") : d.name}</h3>
        <IconAction ref={close} className="files-glyph" aria-label="Close details" onClick={closeDetails}>
          <JigX aria-hidden />
        </IconAction>
      </header>
      <div className="files-inspector-tabs">
        <RowAction aria-pressed={tab === "details"} onClick={() => show("details")}>
          Details
        </RowAction>
        {available && (
          <RowAction aria-pressed={tab === "preview"} onClick={() => show("preview")}>
            Preview
          </RowAction>
        )}
        <RowAction aria-pressed={tab === "activity"} onClick={() => show("activity")}>
          Activity
        </RowAction>
      </div>
      {tab === "preview" ? (
        <SideReader key={d.versionId} d={d} onOpen={onOpen} title={title} />
      ) : (
        <Information d={d} onOpen={onOpen} tab={tab} draft={draft} change={change} />
      )}
    </aside>
  );
}

function Information({
  d,
  onOpen,
  tab,
  draft,
  change,
}: {
  d: DriveItem;
  onOpen: (item: DriveItem) => void;
  tab: "details" | "activity";
  draft?: string;
  change: (s?: string) => void;
}) {
  const client = useClient();
  const { profile, rootName, commands, select, tick, members, personal, workspace } = useOrganizer();
  const { viewer } = useShell();
  const resource = useResource(
    "files:inspect:" + d.id,
    async (c) => {
      const [meta, access, history, flags] = await Promise.all([
        c.files({ op: "metadata", id: d.id }),
        c.files({ op: "access", id: d.id }),
        c.driveActivity(d.id),
        d.app === "drive" && d.versionId && !d.trashedAt
          ? c.files({ op: "deliveryFlags", ids: [d.id] }).catch(() => undefined)
          : undefined,
      ]);
      // A successful delivery lookup is sparse. Only affected files have entries.
      const canVerify = !!flags && !flags[d.id]?.denied.some((a) => ["offline", "download", "copy"].includes(a));
      return { meta, access, history: history.items, canVerify };
    },
    "fresh",
  );
  const [error, report] = useState("");
  const reloadDetails = resource.reload;
  useEffect(() => {
    if (tick) reloadDetails();
  }, [tick, reloadDetails]);
  const data = resource.data;
  const manager = data?.meta.privateManager;
  const managedBy = manager
    ? manager === viewer?.person.id ? "You" : members.data?.members.find((p) => p.id === manager && !p.invited)?.name ?? "Private library manager"
    : d.app !== "drive" ? rootName(d)
    : d.space?.startsWith("team:") ? rootName(d) + " team"
    : personal || d.space === "private" ? "You"
    : d.sharedSpace ? "Private library manager" : workspace + " workspace";
  const latest = data?.history.find((r) =>
    ["file.versioned", "file.created", "file.version_restored", "file.copied", "folder.renamed", "folder.created", "folder.moved"].includes(
      r.action,
    ),
  );
  return (
    <>
      {resource.error ? (
        <div className="files-form-stack">
          <p role="alert">Details unavailable. Check your access.</p>
          <Button onClick={resource.reload}>Try again</Button>
        </div>
      ) : !data ? (
        <p role="status">Loading details…</p>
      ) : tab === "details" ? (
        <>
          <div className="files-inspect-tile">
            <Tile d={d} large />
            <RowAction className="files-inspect-open" aria-label={"Open " + d.name} onClick={() => onOpen(d)}>
              Open <JigExternalLink aria-hidden size={13} />
            </RowAction>
          </div>
          <dl className="files-info-list">
            <div>
              <dt>Type</dt>
              <dd>{format(d).label}</dd>
            </div>
            {d.sizeBytes !== null && (
              <div>
                <dt>Size</dt>
                <dd>{displayBytes(d.sizeBytes)}</dd>
              </div>
            )}
            <div>
              <dt>Location</dt>
              <dd>
                <Place d={d} />
              </dd>
            </div>
            <div>
              <dt>Space</dt>
              <dd>{rootName(d)}</dd>
            </div>
            <div>
              <dt>Managed by</dt>
              <dd dir="auto">{managedBy}</dd>
            </div>
            <div>
              <dt>Added by</dt>
              <dd>
                <Author d={d} />
              </dd>
            </div>
            <div>
              <dt>Modified</dt>
              <dd>{stamp(d.updatedAt)}</dd>
            </div>
            {latest && (
              <div>
                <dt>Last editor</dt>
                <dd>{latest.by.name ?? (latest.by.kind === "user" ? "Workspace member" : latest.by.kind)}</dd>
              </div>
            )}
            {d.kind !== "folder" && !d.trashedAt && !!d.versionId && <IndexDetails rows item={d} />}
            {data.canVerify && <FileIntegrity rows item={d} />}
          </dl>
          <section>
            <h4>Your access</h4>
            <p>
              {roles[data.access.role]}
              {data.access.manager ? " · Manager" : ""}
            </p>
            <small>{[...new Set(data.access.sources.map((s) => sources[s.via]))].join(" · ")}</small>
            {data.meta.writable && (
              <InlineAction className="files-link" onClick={() => commands.setSharing(d)}>
                Manage access
              </InlineAction>
            )}
          </section>
          <section className="files-form-stack">
            <label>
              Description
              {data.meta.writable ? (
                <TextControl
                  aria-label="Description"
                  rows={3}
                  maxLength={2000}
                  placeholder="Add a description"
                  value={draft ?? data.meta.description}
                  onChange={(e) => change(e.target.value)}
                />
              ) : (
                <p>{data.meta.description || "No description"}</p>
              )}
            </label>
            {draft !== undefined && draft !== data.meta.description && (
              <>
                <p>Visible to everyone with access.</p>
                <div className="files-form-footer">
                  <Button size="sm" onClick={() => change(undefined)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={async () => {
                      try {
                        const meta = await client.files({ op: "metadata", id: d.id, description: draft });
                        resource.set({ ...data, meta });
                        change(undefined);
                        commands.refresh();
                        report("");
                      } catch {
                        report("Couldn’t save. Check your access or try again.");
                      }
                    }}
                  >
                    Save description
                  </Button>
                </div>
              </>
            )}
            {error && <p role="alert">{error}</p>}
          </section>
          {!!profile.labels.length && (
            <section>
              <h4>Workspace labels</h4>
              {profile.labels
                .filter((l) => data.meta.labels[l.id])
                .map((l) => (
                  <p key={l.id}>
                    {l.name} · {data.meta.labels[l.id]}
                  </p>
                ))}
              {data.meta.writable && (
                <InlineAction className="files-link" onClick={() => select({ action: "label", items: [d] })}>
                  Edit labels
                </InlineAction>
              )}
            </section>
          )}
          <section>
            <h4>My collections</h4>
            {profile.collections
              .filter((c) => data.meta.collections.includes(c.id))
              .map((c) => (
                <p key={c.id}>{c.name}</p>
              ))}
            <InlineAction className="files-link" onClick={() => select({ action: "collect", items: [d] })}>
              Add to collection
            </InlineAction>
          </section>
        </>
      ) : (
        <ol className="files-history">
          {data.history.map((row) => {
            const text = activityLine(row, false);
            return text ? (
              <li key={row.id}>
                <span>{text}</span>
                <small>{stamp(row.at)}</small>
              </li>
            ) : null;
          })}
          {!data.history.length && <li>No activity yet.</li>}
        </ol>
      )}
    </>
  );
}
