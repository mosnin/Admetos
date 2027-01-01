import { ChevronRight as JigChevronRight } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { filesRoot } from "../../lib/dashboard";
import { useEffect, useRef, useState } from "react";
import type { FilesMembership } from "@admetos/contracts";
import type { Viewer } from "../../client/types";
import { Button, Modal, Input } from "../../components/ui";
import { PageHead } from "../../components/data";
import { useClient, useResource } from "../../lib/data";
import { SymbolIcon } from "./symbol";
import "./workspaces.css";

const locationFor = (workspace: string, resume?: string) =>
  "/auth/login?" +
  new URLSearchParams({
    org: workspace,
    return_to: resume ?? "/files?" + new URLSearchParams({ workspace }),
  });

export function useFileWorkspaces() {
  return useResource("files:workspaces", (client) => client.fileWorkspaces(), "fresh");
}

/** An old tab never adopts an incoming session cookie for its open drafts
 * and uploads. Check again after the tab returns from the background. */
export function useFilesTab(viewer: Viewer | null | undefined) {
  const client = useClient();
  const [status, set] = useState<"ended" | "changed">();
  const first = useRef(viewer?.filesContext);
  if (!first.current && viewer?.filesContext) first.current = viewer.filesContext;
  useEffect(() => {
    if (!viewer?.filesContext || status) return;
    let active = true,
      checking = false;
    const invalidated = (event: Event) => set((event as CustomEvent).detail === "ended" ? "ended" : "changed");
    const check = async () => {
      if (document.visibilityState === "hidden" || checking || !navigator.onLine) return;
      checking = true;
      try {
        const { workspace } = await client.fileWorkspaces(false);
        if (active && workspace.id !== viewer.workspace.id) set("changed");
      } catch {
        /* The HTTP adapter flags authority failures. Offline access has its own limits. */
      } finally {
        checking = false;
      }
    };
    window.addEventListener("admetos:files-context", invalidated);
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      window.removeEventListener("admetos:files-context", invalidated);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [client, viewer?.filesContext, viewer?.workspace.id, status]);
  return first.current && viewer?.filesContext && first.current !== viewer.filesContext ? "changed" : status;
}

export function ClosedWorkspace({ ended, viewer }: { ended: boolean; viewer: Viewer }) {
  return (
    <div className="panel-scroll files-panel">
      <PageHead title="Files" crumb="Files" />
      <div className="files-access-blocked">
        <div role="alert" className="files-form-stack">
          <h2>{ended ? "Check your access" : "Your Admetos workspace changed"}</h2>
          <p>
            {ended ? "This session ended or your membership changed." : "Files paused this tab to keep changes out of the wrong account."} To
            continue, reopen the workspace where you started or open your current Files.
          </p>
          <a className="files-link" href={filesRoot}>
            Open current Files
          </a>
          <a className="files-link" href={locationFor(viewer.workspace.id, location.pathname + location.search + location.hash)}>
            Sign in to {viewer.workspace.name}
          </a>
        </div>
      </div>
    </div>
  );
}

export function WorkspaceMismatch({ viewer, requested, resume }: { viewer: Viewer; requested: string; resume: string }) {
  const directory = useFileWorkspaces();
  const target = directory.data?.workspaces.find((w) => w.id === requested);
  const valid = /^[a-zA-Z0-9_-]{1,128}$/.test(requested);
  return (
    <div className="panel-scroll files-panel">
      <PageHead title="Files" crumb="Files" sub={viewer.workspace.name} />
      <div className="files-access-blocked">
        <div className="files-form-stack">
          <h2>Open in {target ? <bdi>{target.name}</bdi> : "another workspace"}</h2>
          <p>
            You’re signed in to <bdi>{viewer.workspace.name}</bdi>. This link points to a different Admetos workspace.
          </p>
          {directory.status === "loading" ? (
            <p role="status">Checking your workspaces…</p>
          ) : (
            !target && (
              <p>
                {valid
                  ? "Choose an account with access, or ask the sender to share the file with your current account."
                  : "This link has an invalid workspace. Ask the sender for a new link."}
              </p>
            )
          )}
          {valid && (
            <a className="files-link" href={locationFor(requested, resume)}>
              {target ? "Switch to " + target.name + " and continue" : "Choose account and continue"}
            </a>
          )}
          <a className="files-link" href={filesRoot}>
            Stay in {viewer.workspace.name}
          </a>
        </div>
      </div>
    </div>
  );
}

function WorkspaceName({ entry }: { entry: FilesMembership }) {
  return (
    <>
      <span className="files-workspace-icon">
        <SymbolIcon name={entry.personal ? "lock" : "people"} size={19} />
      </span>
      <span>
        <strong dir="auto">{entry.name}</strong>
        <small>
          {entry.personal ? "Personal Files" : entry.slug + " · " + ({ owner: "Owner", admin: "Admin", member: "Member" } as const)[entry.role]}
        </small>
      </span>
    </>
  );
}

export function WorkspaceChooser({ close }: { close: () => void }) {
  const directory = useFileWorkspaces();
  const [filter, search] = useState("");
  const [destination, select] = useState<string>();
  const data = directory.data;
  const target = data?.workspaces.find((w) => w.id === destination);
  const active = data?.workspace;
  const shown = data?.workspaces.filter((w) =>
    (w.name + " " + (w.personal ? "personal" : w.slug)).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <Modal
      open
      title={target ? "Switch to " + target.name + "?" : "Switch workspace"}
      onClose={close}
      footer={
        target ? (
          <>
            <Button onClick={() => select(undefined)}>Back</Button>
            <Button variant="primary" onClick={() => window.location.assign(locationFor(target.id))}>
              Switch workspace
            </Button>
          </>
        ) : (
          <Button onClick={close}>Done</Button>
        )
      }
    >
      <div className="files-workspaces">
        {directory.error ? (
          <div role="alert">
            Couldn’t check your memberships. <Button onClick={directory.reload}>Try again</Button>
          </div>
        ) : !data ? (
          <p role="status">Checking your workspaces…</p>
        ) : target ? (
          <>
            <div className="files-workspace-entry">
              <WorkspaceName entry={target} />
            </div>
            <p>
              Admetos will open {target.personal ? "your personal Files" : "the " + target.name + " workspace"}. Files in{" "}
              <bdi>{active?.name}</bdi> stay there.
            </p>
            <p>Finish uploads and save open edits first. Other Files tabs in this browser will pause when the workspace changes.</p>
          </>
        ) : (
          <>
            <p>Choose where to open Files. Each workspace has its own storage and sharing settings.</p>
            {data.workspaces.length > 5 && (
              <Input
                type="search"
                aria-label="Find a workspace"
                placeholder="Find a workspace"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
            )}
            <ul aria-label="Your workspaces">
              {shown?.map((w) => (
                <li key={w.id}>
                  {w.id === active?.id ? (
                    <div className="files-workspace-entry" aria-current="true">
                      <WorkspaceName entry={w} />
                      <small>Current</small>
                    </div>
                  ) : (
                    <RowAction className="files-workspace-entry" type="button" onClick={() => select(w.id)}>
                      <WorkspaceName entry={w} />
                      <JigChevronRight aria-hidden size={16} />
                    </RowAction>
                  )}
                </li>
              ))}
            </ul>
            {shown?.length === 0 && <p role="status">No workspaces match that search.</p>}
            {data.workspaces.length === 1 && <p>This is your only workspace on this account.</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
