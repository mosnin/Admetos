// Screen: a person asks "what can my agents reach, and is it working?". Primary: connect a tool.
// Connecting and managing happen on Accounts (ADR 0035 decision 7: the secret-collecting flow is the
// issuer's), so every action here is a link there; this screen is the overview.
// Adapted from yoji (Apache-2.0): grouped list, one group per owner.
import { useSearchParams } from "react-router";
import type { Connection } from "../client/types";
import { Add, Connections as Plug } from "../components/icons";
import { Load } from "../components/load";
import { EmptyState, Group, Pill, Row, ViewHeader } from "../components/ui";
import { useResource } from "../lib/data";
import { relative } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";

const STATUS: Record<Connection["status"], { word: string; tone?: "danger" | "warning" | "success" }> = {
  active: { word: "Working" },
  pending: { word: "Finishing", tone: "warning" },
  failed: { word: "Needs a look", tone: "danger" },
  revoked: { word: "Revoked" },
};

export function grantLine(c: Connection): string {
  if (!c.grants.length) return "No one may use it yet";
  if (c.grants.some((g) => g.kind === "members")) return "Everyone in the workspace";
  const names = c.grants.map((g) => g.name);
  return names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" and ");
}

export function ConnectionsPage() {
  const { openNav, viewer } = useShell();
  const r = useResource("connections", (c) => c.connections());
  const [params] = useSearchParams();
  const focus = params.get("connection");
  const manage = viewer ? accountsUrl(viewer.workspace, "connections") : undefined;
  const connect = (
    <a href={manage} className="press hit inline-flex h-7 items-center gap-1.5 rounded-full bg-primary px-2.5 text-[0.78125rem] font-medium text-primary-foreground">
      <Add size={16} />
      Connect
    </a>
  );
  return (
    <>
      <ViewHeader title="Connections" sub="Tools your agents may use" onMenu={openNav} actions={connect} />
      <div className="panel-scroll">
        <Load r={r} rows={4}>
          {(list) =>
            list.length ? (
              <div className="tl">
                {(["workspace", "me"] as const).map((owner) => {
                  const rows = list.filter((c) => c.owner === owner);
                  if (!rows.length || (owner === "workspace" && viewer?.workspace.personal)) return null;
                  return (
                    <Group key={owner} title={owner === "me" ? "Yours" : "The workspace's"} count={rows.length}>
                      {rows.map((c) => (
                        <Row
                          key={c.id}
                          href={manage}
                          lead={<Plug size={16} className={c.id === focus ? "text-primary" : "text-muted-foreground"} />}
                          title={
                            <>
                              {c.label}
                              {c.account ? <span className="text-muted-foreground"> {c.account}</span> : null}
                            </>
                          }
                          sub={`${grantLine(c)}, connected ${relative(c.connectedAt)}`}
                          end={<Pill tone={STATUS[c.status].tone}>{STATUS[c.status].word}</Pill>}
                        />
                      ))}
                    </Group>
                  );
                })}
              </div>
            ) : (
              <EmptyState title="Nothing connected yet" line="Connect GitHub, Vercel, Cloudflare, Gmail and more. You choose which agents may use each one." action={connect} />
            )
          }
        </Load>
      </div>
    </>
  );
}
