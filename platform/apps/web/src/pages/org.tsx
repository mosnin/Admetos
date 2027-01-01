import { InlineAction } from "../components/actions";
// Screen: a team admin asks "who is in this workspace, who is around, and who owns which agents?".
// Primary: invite someone. Roles, teams and invitations change on Accounts (the issuer owns membership,
// ADR 0042), so every change here is a link there; this screen is the overview, one table and a sheet.
// A solo account has no one to list: it sees one invitation and no org chrome.
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Agent, Member, Team } from "../client/types";
import { agentCounts, Orb } from "../components/agent";
import { WorkspaceAiNetwork as Agents, Clock, Mail, User as Person } from "@orbit/core/icons";
import { type Column, DataTable, Facts, FilterMenu, PageHead, RowMenu, SearchField, Section, StatTile, TableFoot, TickMeter, useListing } from "../components/data";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { Avatar, Badge, buttonCls, Empty, Segmented } from "../components/ui";
import { useResource } from "../lib/data";
import { now, relative, stamp } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";
import { EmptyNote } from "../components/page";
import { Sheet } from "../components/sheet";

const ROLE: Record<Member["role"], string> = { owner: "Owner", admin: "Admin", member: "Member" };

export function byTeam(members: Member[], teams: { id: string; name: string }[]): [string, Member[]][] {
  const out: [string, Member[]][] = teams.map((t) => [t.name, members.filter((m) => m.teams.includes(t.id))]);
  const loose = members.filter((m) => !m.teams.length);
  if (loose.length) out.push([teams.length ? "No team" : "Everyone", loose]);
  return out.filter(([, rows]) => rows.length);
}

/** Where a person is: here now, when last seen, or invited and not joined. Empty when the viewer may not see it. */
export function presence(m: Member): string {
  if (m.invited) return "Invited, not joined yet";
  if (m.online) return "Here now";
  if (m.lastSeenAt === undefined) return "";
  return m.lastSeenAt ? `Last seen ${relative(m.lastSeenAt)}` : "Not seen lately";
}

/** Every count on the page, from one place. Invited people are counted apart from people who joined, and every
 * team counts, an empty one too: it exists in Accounts and shows in the Teams list. */
export function memberCounts(members: Member[], teams: Team[]) {
  const joined = members.filter((m) => !m.invited);
  return {
    people: joined.length,
    invited: members.length - joined.length,
    here: joined.filter((m) => m.online).length,
    teams: teams.length,
    emptyTeams: teams.filter((t) => !members.some((m) => m.teams.includes(t.id))).length,
  };
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
/** People, and invited people apart from them: "12 people, 2 invited". */
export const peopleLine = (c: ReturnType<typeof memberCounts>) => `${n(c.people, "person", "people")}${c.invited ? `, ${c.invited} invited` : ""}`;

/** The line under the title: how many people, how many teams, how many around. */
export function membersSummary(members: Member[], teams: Team[]): string {
  const c = memberCounts(members, teams);
  return [peopleLine(c), c.teams ? n(c.teams, "team", "teams") : null, `${c.here} here now`].filter(Boolean).join(" · ");
}

type Tab = "all" | "here" | "admins" | "invited";
const TABS: Record<Tab, (m: Member) => boolean> = {
  all: () => true,
  here: (m) => m.online,
  admins: (m) => m.role !== "member",
  invited: (m) => !!m.invited,
};
const TAB_LABEL: Record<Tab, string> = { all: "All", here: "Here now", admins: "Owners and admins", invited: "Invited" };

export function OrgPage() {
  const { viewer } = useShell();
  const r = useResource("members", (c) => c.members());
  const a = useResource("agents", (c) => c.agents());
  const counts = agentCounts(a.status === "ready" ? a.data : []);
  const manage = viewer ? accountsUrl(viewer.workspace, "members") : "#";
  const solo = viewer?.workspace.personal ?? false;
  const invite = (label: string) => (
    <a href={manage} className={buttonCls("primary", "sm")}>
      {label}
    </a>
  );
  const alone = solo || (r.status === "ready" && r.data.members.length < 2);
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead title="Members" sub={alone ? " " : r.status === "ready" ? membersSummary(r.data.members, r.data.teams) : " "} actions={alone ? null : invite("Invite")} />
        <Load r={r} rows={8}>
          {({ members, teams }) =>
            !alone ? (
              <>
                <Kpis members={members} counts={counts} manager={viewer?.workspace.role !== "member"} />
                <People members={members} teams={teams} manage={manage} owns={(m) => counts.byOwner.get(m.id) ?? 0} />
                <Teams members={members} teams={teams} manage={manage} />
              </>
            ) : (
              <Empty title="Invite people" action={invite("Invite people")}>Work beside other people and their agents. They see what you share, nothing more.</Empty>
            )
          }
        </Load>
      </div>
    </div>
  );
}

const WEEK = 7 * 86_400_000;

function Kpis({ members, counts, manager }: { members: Member[]; counts: ReturnType<typeof agentCounts>; manager: boolean }) {
  const joined = members.filter((m) => !m.invited);
  const here = joined.filter((m) => m.online);
  const week = joined.filter((m) => m.online || (m.lastSeenAt && Date.parse(m.lastSeenAt) >= now() - WEEK));
  const invited = members.filter((m) => m.invited);
  const owns = (m: Member) => counts.byOwner.get(m.id) ?? 0;
  const owners = joined.filter((m) => owns(m) > 0);
  const top = [...owners].sort((a, b) => owns(b) - owns(a))[0];
  return (
    <div className="kpis">
      <StatTile
        icon={Person}
        label="Here now"
        value={
          <>
            <LiveNumber value={here.length} />
            <span className="st-of"> of {joined.length}</span>
          </>
        }
        meter={<TickMeter value={here.length} max={Math.max(1, joined.length)} label={`${here.length} of ${joined.length} here now`} tone="success" />}
        foot={here.length ? here.map((m) => m.name.split(" ")[0]).slice(0, 3).join(", ") + (here.length > 3 ? ` and ${here.length - 3} more` : "") : "No one right now"}
      />
      {/* Last activity and invitations are for owners and admins (Accounts' members page): a member is not shown counts built without them. */}
      {manager ? <StatTile icon={Clock} label="Around this week" value={<LiveNumber value={week.length} />} foot={joined.length - week.length ? `${joined.length - week.length} not seen in a week` : "Everyone"} /> : null}
      <StatTile icon={Agents} label="Agents they own" value={<LiveNumber value={counts.owned} />} foot={top ? `${owners.length} ${owners.length === 1 ? "person owns" : "people own"} them, most ${top.name.split(" ")[0]} with ${owns(top)}` : "No one owns an agent yet"} />
      {manager ? <StatTile icon={Mail} label="Invitations waiting" tone={invited.length ? "attention" : undefined} value={<LiveNumber value={invited.length} />} foot={invited.length ? "Resend or cancel them in Accounts" : "Everyone invited has joined"} /> : null}
    </div>
  );
}

function Who({ m, onOpen }: { m: Member; onOpen: () => void }) {
  return (
    <InlineAction type="button" className="cell-link w-full text-left" onClick={onOpen}>
      {/* Presence is the one dot the app draws, and only for a person (owner's rule). */}
      <Avatar actor={{ type: "user", name: m.name }} size={28} online={m.invited ? undefined : m.online} />
      <span className="min-w-0">
        <span className="cell-t">{m.name}</span>
        <span className="cell-s">{m.email}</span>
      </span>
    </InlineAction>
  );
}

function TeamChips({ ids, names }: { ids: string[]; names: Map<string, string> }) {
  if (!ids.length) return <span className="text-faint">No team</span>;
  return (
    <span className="flex max-w-full min-w-0 items-center gap-1 overflow-hidden">
      {ids.slice(0, 2).map((id) => (
        <span key={id} className="flex min-w-0 shrink">
          <Badge>{names.get(id) ?? "A removed team"}</Badge>
        </span>
      ))}
      {ids.length > 2 ? <span className="t-meta shrink-0 tabular text-faint">+{ids.length - 2}</span> : null}
    </span>
  );
}

function People({ members, teams, manage, owns }: { members: Member[]; teams: Team[]; manage: string; owns: (m: Member) => number }) {
  const [params, setParams] = useSearchParams();
  const [team, setTeam] = useState("any");
  const names = useMemo(() => new Map(teams.map((t) => [t.id, t.name])), [teams]);
  const narrowed = useMemo(() => members.filter((m) => team === "any" || (team === "none" ? !m.teams.length : m.teams.includes(team))), [members, team]);
  const l = useListing(narrowed, { tabs: TABS, initial: "all" as Tab, text: (m) => `${m.name} ${m.email} ${ROLE[m.role]} ${m.teams.map((t) => names.get(t) ?? "").join(" ")}`, size: 10 });
  const focus = params.get("member");
  const open = focus ? (members.find((m) => m.id === focus) ?? null) : null;
  const show = (m: Member) => setParams({ member: m.id });
  const columns: Column<Member>[] = [
    { key: "who", header: "Person", width: "32%", phone: "title", cell: (m) => <Who m={m} onOpen={() => show(m)} /> },
    { key: "teams", header: "Teams", width: "24%", hide: "md", cell: (m) => <TeamChips ids={m.teams} names={names} /> },
    { key: "role", header: "Role", width: "11%", phone: "end", cell: (m) => (m.role === "member" ? <span className="text-muted-foreground">Member</span> : <Badge tone="accent">{ROLE[m.role]}</Badge>) },
    { key: "agents", header: "Agents", width: "9%", align: "end", hide: "lg", cell: (m) => <span className={`tabular ${owns(m) ? "" : "text-faint"}`}>{owns(m)}</span> },
    { key: "seen", header: "Around", width: "18%", phone: "meta", cell: (m) => <span className={m.online ? "" : "text-muted-foreground"}>{presence(m)}</span> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (m) => (
        <RowMenu
          label={`Actions for ${m.name}`}
          items={[
            { label: "Details", onSelect: () => show(m) },
            ...(m.invited ? [{ label: "Resend or cancel in Accounts", href: manage }] : [{ label: "Change role in Accounts", href: manage }, { label: "Change teams in Accounts", href: manage }]),
            { label: "Copy email", onSelect: () => void navigator.clipboard?.writeText(m.email) },
          ]}
        />
      ),
    },
  ];
  return (
    <Section title="People" meta={peopleLine(memberCounts(members, teams))} flush>
      <div className="tbar">
        <Segmented label="People by presence and role" value={l.tab} onChange={l.setTab} options={(Object.keys(TABS) as Tab[]).map((t) => ({ value: t, label: TAB_LABEL[t], count: l.count(t) }))} />
        <div className="tbar-r">
          <SearchField label="Search people" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
          <FilterMenu
            label="Team"
            value={team}
            options={[{ value: "any", label: "Every team" }, ...teams.map((t) => ({ value: t.id, label: t.name })), { value: "none", label: "No team" }]}
            onChange={(v) => {
              setTeam(v);
              l.reset();
            }}
          />
        </div>
      </div>
      {l.shown.length ? <DataTable label="People" columns={columns} rows={l.shown} rowKey={(m) => m.id} /> : <EmptyNote>{l.q ? `No one matches “${l.q}”.` : l.tab === "here" ? "No one is here right now." : `No one here is ${TAB_LABEL[l.tab].toLowerCase()}.`}</EmptyNote>}
      <TableFoot shown={l.shown.length} total={l.rows.length} note="Roles and teams change in Accounts" page={l.page} pages={l.pages} onPage={l.setPage} />
      <MemberSheet m={open} names={names} manage={manage} onClose={() => setParams({}, { replace: true })} />
    </Section>
  );
}

function MemberSheet({ m, names, manage, onClose }: { m: Member | null; names: Map<string, string>; manage: string; onClose: () => void }) {
  const agents = useResource("agents", (c) => c.agents());
  const theirs: Agent[] = m && agents.status === "ready" ? agents.data.filter((a) => a.owner?.id === m.id) : [];
  return (
    <Sheet
      open={m !== null}
      onClose={onClose}
      title={m?.name ?? "Person"}
      footer={
        m ? (
          <a href={manage} className={buttonCls("primary")}>
            {m.invited ? "Resend or cancel in Accounts" : "Manage in Accounts"}
          </a>
        ) : null
      }
    >
      {m ? (
        <>
          <Facts
            rows={[
              ["Email", <span key="e" className="break-all">{m.email}</span>],
              ["Role", ROLE[m.role]],
              ...(presence(m) ? ([["Around", presence(m)]] as [string, string][]) : []),
              ...(m.lastSeenAt && !m.online ? ([["Last seen", stamp(m.lastSeenAt)]] as [string, string][]) : []),
              ["Teams", m.teams.length ? m.teams.map((t) => names.get(t) ?? "A removed team").join(", ") : "No team"],
            ]}
          />
          <div className="flex items-start gap-3 px-5 pt-4">
            <h3 className="text-[13px] font-normal text-muted-foreground">Agents they own</h3>
          </div>
          {theirs.length ? (
            <ul className="list">
              {theirs.map((a) => (
                <li key={a.id} className="list-r rounded-lg">
                  <Orb agent={a} size={24} />
                  <Link to={`/agents/${a.id}`} className="min-w-0 flex-1">
                    <span className="cell-t">{a.name}</span>
                    <span className="cell-s">{a.doing ?? a.home.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyNote>No agents you can see.</EmptyNote>
          )}
        </>
      ) : null}
    </Sheet>
  );
}

/** "5 teams, 1 with no one yet". */
const teamsLine = (c: ReturnType<typeof memberCounts>) => `${n(c.teams, "team", "teams")}${c.emptyTeams ? `, ${c.emptyTeams} with no one yet` : ""}`;

function Teams({ members, teams, manage }: { members: Member[]; teams: Team[]; manage: string }) {
  if (!teams.length) return null;
  return (
    <Section title="Teams" meta={teamsLine(memberCounts(members, teams))} flush>
      <ul className="list">
        {teams.map((t) => {
          const in_ = members.filter((m) => m.teams.includes(t.id));
          const here = in_.filter((m) => m.online).length;
          return (
            <li key={t.id} className="list-r rounded-lg">
              <span className="min-w-0 flex-1">
                <span className="cell-t">{t.name}</span>
                <span className="cell-s">{in_.length ? `${in_.length} ${in_.length === 1 ? "person" : "people"}${here ? `, ${here} here now` : ""}` : "No one yet"}</span>
              </span>
              <span className="orbs shrink-0 max-sm:hidden" aria-hidden>
                {in_.slice(0, 4).map((m) => (
                  <Avatar key={m.id} actor={{ type: "user", name: m.name }} size={22} />
                ))}
              </span>
              <a href={manage} className="t-meta shrink-0 text-muted-foreground hover:text-foreground">
                Manage
              </a>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
