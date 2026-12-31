import { useMemo } from "react";
import { useNavigate } from "react-router";
import { CommandMenu, Dialog, type CommandGroup } from "../../.apollo/build/controls";
import type { Agent } from "../client/types";
import { useResource } from "../lib/data";
import { fileLink } from "../pages/files/formats";
import { Orb } from "./agent";
import { FileArt, FolderArt } from "./file-art";
import type { Icon } from "./icons";

export interface Place {
  to: string;
  label: string;
  icon: Icon;
}

interface SearchProps {
  open: boolean;
  onClose: () => void;
  places: Place[];
  agents: Agent[];
}

export function SearchDialog({ open, onClose, ...props }: SearchProps) {
  return (
    <Dialog
      title="Search Admetos"
      open={open}
      closeButton={false}
      onOpenChange={(show) => { if (!show) onClose(); }}
      className="admetos-dialog apollo-bare workspace-search"
      width={560}
    >
      {open && <WorkspaceCommands {...props} onClose={onClose} />}
    </Dialog>
  );
}

function WorkspaceCommands({ onClose, places, agents }: Omit<SearchProps, "open">) {
  const navigate = useNavigate();
  const recent = useResource("search:recent-files", (client) => client.drive({ view: "recent" }), "fresh");
  const groups = useMemo<CommandGroup[]>(() => [
    {
      id: "suggestions",
      label: "Recent files",
      commands: (recent.data?.items ?? []).slice(0, 4).map((item) => ({
        id: fileLink(item),
        label: item.name,
        hint: item.readOnly ? "View only" : "Files",
        icon: item.kind === "folder" ? <FolderArt /> : <FileArt name={item.name} size={20} />,
      })),
    },
    {
      id: "destinations",
      label: "Workspace",
      commands: places.map(({ to, label, icon: Icon }) => ({
        id: to, label, icon: <Icon size={16} />,
        keywords: to === "/files" ? "Drive folders documents storage" : undefined,
      })),
    },
    {
      id: "agents",
      label: "Agents",
      commands: agents.map((agent) => ({
        id: `/agents/${encodeURIComponent(agent.id)}`,
        label: agent.name, hint: agent.home.label, icon: <Orb agent={agent} size={20} />,
      })),
    },
  ], [recent.data, places, agents]);
  return (
    <CommandMenu
      autoFocus
      groups={groups}
      placeholder="Search files, pages and agents"
      onClose={onClose}
      onRun={(id, query) => {
        onClose();
        if (id === "find-files" || id === "find-work") {
          const path = id === "find-files" ? "/files" : "/work";
          navigate(path + "?" + new URLSearchParams({ q: query ?? "" }));
        } else if (id === "/dashboard" || id.startsWith("/dashboard/") || id.startsWith("https://")) {
          window.location.assign(id);
        } else {
          navigate(id);
        }
      }}
    />
  );
}
