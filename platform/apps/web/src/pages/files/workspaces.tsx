import {
  Dialog,
  Select,
  WorkspaceButton,
  Loading,
} from "../../../.apollo/build/controls";
import { filesRoot } from "../../lib/dashboard";
import { useEffect, useState } from "react";
import type { Viewer } from "../../client/types";
import { useClient, useResource } from "../../lib/data";

const locationFor = (workspace: string, resume?: string) =>
  "/auth/login?" +
  new URLSearchParams({
    org: workspace,
    return_to: resume ?? "/files?" + new URLSearchParams({ workspace }),
  });

export function useFileWorkspaces() {
  return useResource(
    "files:workspaces",
    (client) => client.fileWorkspaces(),
    "fresh",
  );
}

/** An old tab never adopts an incoming session cookie for its open drafts
 * and uploads. Check again after the tab returns from the background. */
export function useFilesTab(viewer: Viewer | null | undefined) {
  const client = useClient();
  const [status, set] = useState<"ended" | "changed">();
  const [first, remember] = useState(viewer?.filesContext);
  if (!first && viewer?.filesContext) remember(viewer.filesContext);
  useEffect(() => {
    if (!viewer?.filesContext || status) return;
    let active = true,
      checking = false;
    const invalidated = (event: Event) =>
      set((event as CustomEvent).detail === "ended" ? "ended" : "changed");
    const check = async () => {
      if (
        document.visibilityState === "hidden" ||
        checking ||
        !navigator.onLine
      )
        return;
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
  return first && viewer?.filesContext && first !== viewer.filesContext
    ? "changed"
    : status;
}

export function ClosedWorkspace({
  ended,
  viewer,
}: {
  ended: boolean;
  viewer: Viewer;
}) {
  const resume = location.pathname + location.search + location.hash;
  return (
    <Dialog
      open
      closeOnBackdrop={false}
      closeButton={false}
      title={ended ? "Check your access" : "Your Admetos workspace changed"}
      description={
        ended
          ? "This session ended or your membership changed."
          : "Files paused this tab to keep changes out of the wrong account."
      }
      footer={
        <>
          <WorkspaceButton asChild variant="secondary">
            <a href={filesRoot}>Open current Files</a>
          </WorkspaceButton>
          <WorkspaceButton asChild>
            <a href={locationFor(viewer.workspace.id, resume)}>
              Sign in to {viewer.workspace.name}
            </a>
          </WorkspaceButton>
        </>
      }
    />
  );
}

export function WorkspaceMismatch({
  viewer,
  requested,
  resume,
}: {
  viewer: Viewer;
  requested: string;
  resume: string;
}) {
  const directory = useFileWorkspaces();
  const target = directory.data?.workspaces.find((w) => w.id === requested);
  const valid = /^[a-zA-Z0-9_-]{1,128}$/.test(requested);
  const pending = directory.status === "loading";
  return (
    <Dialog
      open
      closeOnBackdrop={false}
      closeButton={false}
      title={target ? `Open in ${target.name}` : "Open in another workspace"}
      description={`You’re signed in to ${viewer.workspace.name}. This link points to a different Admetos workspace.`}
      footer={
        <>
          <WorkspaceButton asChild variant="secondary">
            <a href={filesRoot}>Stay in {viewer.workspace.name}</a>
          </WorkspaceButton>
          {valid && !pending && (
            <WorkspaceButton asChild>
              <a href={locationFor(requested, resume)}>
                {target
                  ? "Switch to " + target.name + " and continue"
                  : "Choose account and continue"}
              </a>
            </WorkspaceButton>
          )}
        </>
      }
    >
      {pending ? (
        <Loading />
      ) : !target ? (
        valid ? (
          "Choose an account with access, or ask the sender to share the file with your current account."
        ) : (
          "This link has an invalid workspace. Ask the sender for a new link."
        )
      ) : null}
    </Dialog>
  );
}

export function WorkspaceChooser({ close }: { close: () => void }) {
  const directory = useFileWorkspaces();
  const [destination, select] = useState<string>();
  const data = directory.data;
  const active = data?.workspace;
  const target = data?.workspaces.find(
    (w) => w.id === destination && w.id !== active?.id,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="Switch workspace"
      description={
        target
          ? `Finish uploads and save open edits first. Your files in ${active?.name} stay there. Other Files tabs will pause when this workspace changes.`
          : "Choose where to open Files. Each workspace has its own storage and sharing settings."
      }
      footer={
        <>
          <WorkspaceButton variant="secondary" onClick={close}>
            Cancel
          </WorkspaceButton>
          <WorkspaceButton
            disabled={!target}
            onClick={() => {
              if (target) window.location.assign(locationFor(target.id));
            }}
          >
            Switch workspace
          </WorkspaceButton>
        </>
      }
    >
      {directory.error ? (
        <div role="alert">
          Couldn’t check your memberships.{" "}
          <WorkspaceButton onClick={directory.reload}>
            Try again
          </WorkspaceButton>
        </div>
      ) : !data ? (
        <Loading />
      ) : (
        <Select
          label="Workspace"
          value={destination ?? active?.id ?? null}
          onChange={select}
          options={data.workspaces.map((w) => ({
            label: w.name,
            value: w.id,
            description: [
              w.personal ? "Personal Files" : w.slug,
              w.role,
              w.id === active?.id ? "Current" : "",
            ]
              .filter(Boolean)
              .join(" · "),
          }))}
        />
      )}
    </Dialog>
  );
}
