import { useMemo, type ReactNode } from "react";
import {
  AgentActivityScreen,
  WorkspaceShell,
  type ActivityApp,
  type ActivityItem,
  type AppShellProps,
  type ShellGroup,
  Activity,
  Archive,
  Book,
  Bot,
  ChartBars,
  Clock,
  CreditCard,
  Database,
  Folder,
  FolderOpen,
  Grid2x2,
  House,
  Key,
  Layers2,
  RefreshCw,
  ShieldCheck,
  SquareCheck,
  Star,
  Trash,
  Users,
  WorkspacePlug,
  FileText,
} from "../../apps/web/.apollo/build/controls";
import { displayBytes } from "../../apps/web/src/pages/files/formats";
import { nav, type Page } from "./overview";
import type { Cloud, EventRow } from "./model";

interface Props {
  data: Cloud;
  page: Page;
  loading: boolean;
  refresh: () => void;
  go: (to: Page) => void;
  files: (query?: Record<string, string>) => string;
  inspect: (item: EventRow) => void;
  switchSpace: () => void;
  children: ReactNode;
}

function leaveAccount() {
  const form = document.createElement("form");
  form.method = "post";
  form.action = "/logout";
  document.body.append(form);
  form.submit();
}

export function Workspace({
  data,
  page,
  loading,
  refresh,
  go,
  files,
  inspect,
  switchSpace,
  children,
}: Props) {
  const { workspace, account } = data;
  const org = encodeURIComponent(workspace.slug);
  const recent = data.files?.recent ?? [];
  const usage = data.files?.usage;
  const openFiles = (params?: Record<string, string>) =>
    window.location.assign(files(params));
  const address = (url: string) => () => window.location.assign(url);
  const activity = useMemo(() => {
    const events = data.items.filter((item) =>
      Number.isFinite(Date.parse(item.at)),
    );
    const apps: ActivityApp[] = [
      ...new Set(events.map((item) => item.source)),
    ].map((source) => ({
      id: source,
      name: source,
      icon: source === "drive" ? Folder : Activity,
    }));
    const items: ActivityItem[] = events.map((item) => ({
      id: item.id,
      at: Date.parse(item.at),
      app: item.source,
      text: item.title,
      by: item.approval && item.state === "Approved" ? "approved" : "auto",
      details: [
        { label: "Status", value: item.state },
        { label: "Source", value: item.source },
      ],
      preview: item.reason,
      task: item.id,
    }));
    return { items, apps };
  }, [data.items]);
  const targets = new Map<string, () => void>([
    ["Files", () => openFiles()],
    ["Folders", () => openFiles()],
    ["Recent", () => openFiles({ view: "recent" })],
    ["Starred", () => openFiles({ view: "starred" })],
    ["Shared with me", () => openFiles({ view: "shared" })],
    ["App files", () => openFiles({ view: "apps" })],
    ["Trash", () => openFiles({ view: "trash" })],
    ["Storage", () => openFiles({ view: "storage" })],
    ["Products", address("/dashboard/products?org=" + org)],
    ["Members", address("/orgs/" + org)],
    ["Workspaces", switchSpace],
    ["Workspace settings", address("/orgs/" + org)],
    ["AI clients", address("/mcp-keys?org=" + org)],
    ["Profile", address("/account")],
    ["Permissions", () => (activity.items.length ? go("access") : openFiles())],
    ["Analytics", () => go("telemetry")],
    ["Billing", () => go("usage")],
    ["Refresh", refresh],
    [
      "Poggle Spaces",
      address("/dashboard/products/poggle?view=context&org=" + org),
    ],
    ["New chat", address("/dashboard/work?fileWork=open")],
    ["Log out", leaveAccount],
    ["Help & feedback", address("/support")],
    ["Documentation", address("/docs")],
    ["Changelog", address("/dashboard/activity?org=" + org)],
    ["Create workspace", address("/dashboard/new")],
    ["Download apps", address("/dashboard/products?org=" + org)],
  ]);
  for (const [key, label] of Object.entries(nav))
    targets.set(label, () => go(key as Page));
  const groups: ShellGroup[] = [
    {
      label: "Workspace",
      items: [
        { label: "Products", icon: Grid2x2 },
        { label: "Workspaces", icon: Layers2 },
        ...(data.hasPoggle ? [{ label: "Poggle Spaces", icon: Book }] : []),
        { label: nav.agents, icon: Bot },
        { label: nav.integrations, icon: WorkspacePlug },
        { label: nav.access, icon: SquareCheck },
        { label: nav.telemetry, icon: Activity },
        { label: nav.evaluations, icon: ChartBars },
        { label: nav.usage, icon: CreditCard },
      ],
    },
    {
      label: usage
        ? `${displayBytes(usage.bytes)} of ${displayBytes(usage.quota)}`
        : "Files",
      items: [
        { label: "Recent", icon: Clock },
        { label: "Starred", icon: Star },
        { label: "Shared with me", icon: Users },
        { label: "App files", icon: Archive },
        { label: "Trash", icon: Trash },
        { label: "Storage", icon: Database },
      ],
    },
  ];
  if (recent.length) {
    const links = recent.map(({ name, urn }) => {
      let label = name;
      for (let i = 2; targets.has(label); i++) label = `${name} (${i})`;
      targets.set(label, () => openFiles({ item: urn }));
      return { label, icon: FileText };
    });
    groups.push({ label: "Recent files", items: links });
  }
  groups.push({
    label: "Manage",
    items: [
      { label: "Workspace settings", icon: ShieldCheck },
      { label: "AI clients", icon: Key },
      { label: "Refresh", icon: RefreshCw },
    ],
  });

  const props = {
    workspace: workspace.name,
    workspaceMeta: workspace.personal
      ? "Personal"
      : (workspace.role ?? "Workspace"),
    user: account || { name: workspace.name, email: "" },
    projects: [],
    sideCards: false,
    active: nav[page],
    defaultPanelOpen: page !== "home" || !!activity.items.length,
    nav: [
      { label: nav.home, icon: House },
      { label: "Files", icon: FolderOpen },
    ],
    groups,
    onNavigate: (label: string) => targets.get(label)?.(),
  } satisfies Omit<AppShellProps, "children">;
  const empty = !activity.items.length;
  return (
    <div
      className="contents"
      onClickCapture={(event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const menu = target.closest(".ui-dmc__item, .ui-as-menu__item");
        if (!menu) return;
        const text = menu.textContent?.trim() ?? "";
        if (text === "PersonalFree") switchSpace();
        if (
          [
            "Log out",
            "Documentation",
            "Changelog",
            "Help & feedback",
            "Download apps",
            "Create workspace",
          ].includes(text)
        )
          targets.get(text)?.();
      }}
    >
      {page === "home" ? (
        <AgentActivityScreen
          {...props}
          apps={activity.apps}
          items={activity.items}
          loading={loading}
          empty={empty}
          defaultSelected={null}
          labels={{
            activity: "Workspace activity",
            auto: "Events",
            approved: "Approved",
            approvedPlain: "Approved",
            onItsOwn: "Workspace event",
            empty: "No workspace activity yet",
            emptyText:
              "Open Files to upload, organize or share your first document.",
            emptyAction: "Open Files",
            openTask: "View details",
            task: "Event",
            what: "What happened",
            why: "Access",
          }}
          onOpenTask={(id) => {
            const entry = data.items.find((item) => item.id === id);
            if (entry) inspect(entry);
          }}
        />
      ) : (
        <WorkspaceShell {...props}>{children}</WorkspaceShell>
      )}
    </div>
  );
}
