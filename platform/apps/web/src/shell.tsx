import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { WorkspaceShell, type ShellGroup } from "../.apollo/build/controls";
import type { Viewer } from "./client/types";
import { agentCounts } from "./components/agent";
import {
  AgentDockSheet,
  dockAgents,
  useDockLink,
} from "./components/agent-dock";
import {
  WorkspaceAiNetwork as Agents,
  Receipt as Billing,
  CircleCheck as CheckCircle,
  MessageCircle as Chat,
  WorkspacePlug as Connections,
  FolderOpen as Drive,
  ShieldCheck as Governance,
  Home,
  type OrbitIcon as Icon,
  Users as Org,
  Grid2x2 as Products,
  Moon as Theme,
  Briefcase as Work,
} from "@orbit/core/icons";
import { type Place, SearchDialog } from "./components/search-dialog";
import { useCollab } from "./lib/collab";
import { useResource } from "./lib/data";
import { accountsUrl } from "./lib/links";
import {
  dashboardPilot,
  fullPage,
  switchWorkspaceUrl,
  workspacePage,
} from "./lib/dashboard";
import { type ShellCtx, ShellContext, useShell } from "./lib/shell-context";
import { toggleTheme } from "./lib/theme";

export { useShell };

interface Nav {
  to: string;
  label: string;
  icon: Icon;
  count?: number;
  attention?: boolean;
}

export function Shell({ children }: { children: ReactNode }) {
  const viewer = useResource("viewer", (c) => c.viewer());
  const waiting = useResource("approvals:waiting", (c) =>
    c.approvals("waiting"),
  );
  const agents = useResource("agents", (c) => c.agents());
  const setup = useResource("setup", (c) => c.setup());
  const [search, setSearch] = useState(false);
  const [crumb, setCrumb] = useState<string | null>(null);
  const location = useLocation();
  const collaboration = useCollab();
  const files = /^\/(files|drive)\/?$/.test(location.pathname);
  const navigate = useNavigate();
  // A workspace that has not been set up opens on setup; once it is, home is home.
  const fresh = setup.status === "ready" && !setup.data.done;
  useEffect(() => {
    if (!dashboardPilot && fresh && location.pathname === "/")
      navigate(`/welcome${location.search}`, { replace: true });
  }, [fresh, location.pathname, location.search, navigate]);
  useEffect(() => {
    document.title = crumb ? `${crumb} · Admetos` : "Admetos";
  }, [crumb]);
  // Cmd K or Ctrl K opens search from anywhere.
  useEffect(() => {
    if (files) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSearch(true);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [files]);

  const v = viewer.status === "ready" ? viewer.data : null;
  const roster = agents.status === "ready" ? agents.data : [];
  const asks =
    waiting.status === "ready"
      ? waiting.data.filter((a) => a.mayVote).length
      : 0;
  const working = roster.filter((a) => a.state === "working").length;
  // A solo account sees no org chrome (JOBS.md): Members appears only in a team workspace.
  const team = v ? !v.workspace.personal : false;
  const nav: Nav[][] = [
    [
      { to: "/", label: "Home", icon: Home },
      { to: "/files", label: "Files", icon: Drive },
      {
        to: "/agents",
        label: "Agents",
        icon: Agents,
        count: agentCounts(roster).total || undefined,
      },
      { to: "/work", label: "Work", icon: Work, count: working || undefined },
      { to: "/chat", label: "Chat", icon: Chat },
      {
        to: "/governance",
        label: "Approvals",
        icon: Governance,
        count: asks || undefined,
        attention: asks > 0,
      },
    ],
    team ? [{ to: "/org", label: "Members", icon: Org }] : [],
  ];
  if (dashboardPilot && v) {
    const { workspace } = v;
    nav[0] = [
      { to: workspacePage(workspace.slug), label: "Home", icon: Home },
      { to: "/files", label: "Files", icon: Drive },
      ...(collaboration
        ? [
            {
              to: "/work?fileWork=open",
              label: "File assignments",
              icon: CheckCircle,
            },
          ]
        : []),
      {
        to: workspacePage(workspace.slug, "products"),
        label: "Products",
        icon: Products,
      },
      {
        to: workspacePage(workspace.slug, "agents"),
        label: "Agents",
        icon: Agents,
      },
      {
        to: workspacePage(workspace.slug, "activity"),
        label: "Activity",
        icon: Work,
      },
      {
        to: workspacePage(workspace.slug, "approvals"),
        label: "Approvals",
        icon: Governance,
      },
    ];
    nav[1] = team
      ? [{ to: accountsUrl(workspace, "members"), label: "Members", icon: Org }]
      : [];
  }
  const places: Place[] = [...nav.flat(), ...workspacePlaces(v)].map(
    ({ to, label, icon }) => ({ to, label, icon }),
  );

  const { href } = useDockLink();
  const ctx = useMemo<ShellCtx>(
    () => ({
      openNav: () => setSearch(true),
      viewer: v,
      setCrumb,
      headerSlot: null,
    }),
    [v],
  );
  if (files)
    return (
      <ShellContext.Provider value={ctx}>{children}</ShellContext.Provider>
    );
  const links = new Map(places.map((item) => [item.label, item.to]));
  const groups: ShellGroup[] = [
    { label: "Workspace", items: [...(nav[1] ?? []), ...workspacePlaces(v)] },
  ];
  if (fresh && !dashboardPilot) {
    links.set("Getting started", "/welcome");
    groups[0]!.items.push({ label: "Getting started", icon: CheckCircle });
  }
  const dock = dockAgents(roster);
  if (dock.length)
    groups.push({
      label: "Working now",
      items: dock.map((agent, index) => {
        let label = agent.name;
        if (links.has(label)) label += " (" + (index + 1) + ")";
        links.set(label, href(agent.id));
        return { label, icon: Agents };
      }),
    });
  groups.push({
    label: "Account",
    items: [
      { label: "Profile", icon: Org },
      { label: "Switch workspace", icon: Products },
      { label: "Switch theme", icon: Theme },
    ],
  });
  const navigateTo = (label: string) => {
    if (label === "Switch theme") return toggleTheme();
    if (label === "Log out") return signOut();
    if (label === "Profile" && v)
      return window.location.assign(accountsUrl(v.workspace, "account"));
    if (label === "Members" && v && v.workspace.personal)
      return window.location.assign("/dashboard/workspaces");
    if (label === "Switch workspace")
      return window.location.assign(switchWorkspaceUrl);
    if (label === "Create workspace")
      return window.location.assign("/dashboard/new");
    if (label === "Documentation" || label === "Help & feedback")
      return window.location.assign("/docs");
    if (label === "New chat") return navigate("/chat");
    const url = links.get(
      label === "Integrations"
        ? "Connections"
        : label === "Analytics"
          ? "Activity"
          : label === "Changelog"
            ? "Activity"
            : label === "Download apps"
              ? "Products"
              : label,
    );
    if (url) {
      if (fullPage(url)) window.location.assign(url);
      else navigate(url);
    }
  };
  return (
    <ShellContext.Provider value={ctx}>
      <div
        className="contents"
        onClickCapture={(event) => {
          if (!(event.target instanceof Element)) return;
          if (event.target.closest(".ui-as-side__search")) {
            event.preventDefault();
            event.stopPropagation();
            setSearch(true);
            return;
          }
          const label = event.target
            .closest(".ui-dmc__item")
            ?.textContent?.trim();
          if (label === "PersonalFree") navigateTo("Switch workspace");
          if (
            label &&
            [
              "Log out",
              "Documentation",
              "Changelog",
              "Help & feedback",
              "Download apps",
              "Create workspace",
            ].includes(label)
          )
            navigateTo(label);
        }}
      >
        <WorkspaceShell
          workspace={v?.workspace.name ?? "Admetos"}
          workspaceMeta={
            v?.workspace.personal
              ? "Personal"
              : (v?.workspace.role ?? "Workspace")
          }
          user={v?.person ?? { name: "Account", email: "" }}
          nav={nav[0]}
          groups={groups}
          projects={[]}
          sideCards={false}
          defaultPanelOpen={false}
          onNavigate={navigateTo}
          active={
            places.find((item) => item.to.split("?")[0] === location.pathname)
              ?.label ??
            crumb ??
            ""
          }
        >
          <div className="ui-as-page">{children}</div>
        </WorkspaceShell>
      </div>
      <AgentDockSheet agents={roster} />
      <SearchDialog
        open={search}
        onClose={() => setSearch(false)}
        places={places}
        agents={roster}
      />
    </ShellContext.Provider>
  );
}

function workspacePlaces(viewer: Viewer | null): Nav[] {
  const to = (surface: "connections" | "billing") =>
    dashboardPilot && viewer
      ? accountsUrl(viewer.workspace, surface)
      : "/" + surface;
  return [
    { to: to("connections"), label: "Connections", icon: Connections },
    { to: to("billing"), label: "Billing", icon: Billing },
  ];
}

export function signOut() {
  window.dispatchEvent(new Event("admetos:signout"));
  const f = document.createElement("form");
  f.method = "POST";
  f.action = "/auth/logout";
  document.body.append(f);
  f.submit();
}
