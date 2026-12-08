// Screen: a team admin asks "who is here, and who is around?". Primary: invite someone (Accounts).
// Behind a disclosure: each team folds; roles and invitations are managed in Accounts.
// Adapted from yoji (Apache-2.0): grouped list, one group per team.
import type { Member } from "../client/types";
import { PersonAdd } from "../components/icons";
import { Load } from "../components/load";
import { Avatar, EmptyState, Group, Pill, Row, ViewHeader } from "../components/ui";
import { useResource } from "../lib/data";
import { relative } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";

export function byTeam(members: Member[], teams: { id: string; name: string }[]): [string, Member[]][] {
  const out: [string, Member[]][] = teams.map((t) => [t.name, members.filter((m) => m.teams.includes(t.id))]);
  const loose = members.filter((m) => !m.teams.length);
  if (loose.length) out.push([teams.length ? "No team" : "Everyone", loose]);
  return out.filter(([, rows]) => rows.length);
}

export function OrgPage() {
  const { openNav, viewer } = useShell();
  const r = useResource("members", (c) => c.members());
  const manage = viewer ? accountsUrl(viewer.workspace, "members") : undefined;
  const invite = (
    <a href={manage} className="press hit inline-flex h-7 items-center gap-1.5 rounded-full bg-primary px-2.5 text-[0.78125rem] font-medium text-primary-foreground">
      <PersonAdd size={16} />
      Invite
    </a>
  );
  return (
    <>
      <ViewHeader title="Members" sub={r.status === "ready" ? `${r.data.members.length} people, ${r.data.members.filter((m) => m.online).length} here now` : undefined} onMenu={openNav} actions={invite} />
      <div className="panel-scroll">
        <Load r={r} rows={6}>
          {({ members, teams }) =>
            members.length > 1 ? (
              <div className="tl">
                {byTeam(members, teams).map(([team, rows]) => (
                  <Group key={team} title={team} count={rows.length}>
                    {rows.map((m) => (
                      <Row
                        key={`${team}:${m.id}`}
                        href={manage}
                        lead={<Avatar name={m.name} online={m.online} />}
                        title={m.name}
                        sub={m.online ? "Here now" : m.lastSeenAt ? `Last seen ${relative(m.lastSeenAt)}` : m.email}
                        end={
                          <>
                            {m.agents ? <span className="t-meta tabular text-faint max-sm:hidden">{m.agents} {m.agents === 1 ? "agent" : "agents"}</span> : null}
                            {m.role !== "member" ? <Pill>{m.role === "owner" ? "Owner" : "Admin"}</Pill> : null}
                          </>
                        }
                      />
                    ))}
                  </Group>
                ))}
              </div>
            ) : (
              <EmptyState title="Just you so far" line="Invite people to work beside you and your agents. They see what you share, nothing more." action={invite} />
            )
          }
        </Load>
      </div>
    </>
  );
}
