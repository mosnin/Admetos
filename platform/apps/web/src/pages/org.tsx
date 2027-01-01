import { Button as Control } from '@orbit/core/screens/button-clean'
import { Prose } from '@apollo/src/components/docs/Section'
import { Text, ListGroup, InlineLink } from '@orbit/core'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import type { Member, Team } from '../client/types'
import { identity } from '../lib/dashboard'
import { Clock, Mail, User as Person } from '@orbit/core/icons'
import {
  type Column,
  DataTable,
  Facts,
  FilterMenu,
  PageHead,
  RowMenu,
  SearchField,
  Section,
  StatTile,
  TableFoot,
  TickMeter,
  useListing,
} from '../components/data'

import { Load } from '../components/load'
import { Avatar, Badge, Empty, Segmented } from '../components/ui'
import { useResource } from '../lib/data'
import { now, relative, stamp } from '../lib/format'
import { accountsUrl } from '../lib/links'
import { useShell } from '../shell'
import { EmptyNote } from '../components/page'
import { Sheet } from '../components/sheet'

const ROLE: Record<Member['role'], string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
}

export function byTeam(
  members: Member[],
  teams: { id: string; name: string }[],
): [string, Member[]][] {
  const out: [string, Member[]][] = teams.map((t) => [
    t.name,
    members.filter((m) => m.teams.includes(t.id)),
  ])
  const loose = members.filter((m) => !m.teams.length)
  if (loose.length) out.push([teams.length ? 'No team' : 'Everyone', loose])
  return out.filter(([, rows]) => rows.length)
}

/** Where a person is: here now, when last seen, or invited and not joined. Empty when the viewer may not see it. */
export function presence(m: Member): string {
  if (m.invited) return 'Invited, not joined yet'
  if (m.online) return 'Here now'
  if (m.lastSeenAt === undefined) return ''
  return m.lastSeenAt
    ? `Last seen ${relative(m.lastSeenAt)}`
    : 'Not seen lately'
}

/** Every count on the page, from one place. Invited people are counted apart from people who joined, and every
 * team counts, an empty one too: it exists in Accounts and shows in the Teams list. */
export function memberCounts(members: Member[], teams: Team[]) {
  const joined = members.filter((m) => !m.invited)
  return {
    people: joined.length,
    invited: members.length - joined.length,
    here: joined.filter((m) => m.online).length,
    teams: teams.length,
    emptyTeams: teams.filter(
      (t) => !members.some((m) => m.teams.includes(t.id)),
    ).length,
  }
}

const n = (k: number, one: string, many: string) =>
  `${k} ${k === 1 ? one : many}`
/** People, and invited people apart from them: "12 people, 2 invited". */
export const peopleLine = (c: ReturnType<typeof memberCounts>) =>
  `${n(c.people, 'person', 'people')}${c.invited ? `, ${c.invited} invited` : ''}`

/** The line under the title: how many people, how many teams, how many around. */
export function membersSummary(members: Member[], teams: Team[]): string {
  const c = memberCounts(members, teams)
  return [
    peopleLine(c),
    c.teams ? n(c.teams, 'team', 'teams') : null,
    `${c.here} here now`,
  ]
    .filter(Boolean)
    .join(' · ')
}

type Tab = 'all' | 'here' | 'admins' | 'invited'
const TABS: Record<Tab, (m: Member) => boolean> = {
  all: () => true,
  here: (m) => m.online,
  admins: (m) => m.role !== 'member',
  invited: (m) => !!m.invited,
}
const TAB_LABEL: Record<Tab, string> = {
  all: 'All',
  here: 'Here now',
  admins: 'Owners and admins',
  invited: 'Invited',
}

export function OrgPage() {
  const { viewer } = useShell()
  const r = useResource('members', (c) => c.members())
  const manager = viewer?.workspace.role !== 'member'
  const manage = viewer ? accountsUrl(viewer.workspace, 'members') : '#'
  const solo = viewer?.workspace.personal ?? false
  const invite = (label: string) =>
    manager && (
      <Control asChild variant="primary">
        <a href={solo ? identity + '/dashboard/new' : manage}>{label}</a>
      </Control>
    )
  const alone = solo || (r.status === 'ready' && r.data.members.length < 2)
  return (
    <Prose>
      <Prose>
        <PageHead
          title="Members"
          sub={
            alone
              ? ' '
              : r.status === 'ready'
                ? membersSummary(r.data.members, r.data.teams)
                : ' '
          }
          actions={alone ? null : invite('Invite')}
        />
        <Load r={r} rows={8}>
          {({ members, teams }) =>
            !alone ? (
              <>
                <Kpis members={members} manager={manager} />
                <People
                  members={members}
                  teams={teams}
                  manage={manage}
                  manager={manager}
                />
                <Teams members={members} teams={teams} manage={manage} />
              </>
            ) : (
              <Empty
                title={solo ? 'Create a shared workspace' : 'Invite people'}
                action={invite(solo ? 'New workspace' : 'Invite people')}
              >
                {solo
                  ? 'Keep your personal workspace private and invite people to a new one.'
                  : 'Invite your team to share work and connect products.'}
              </Empty>
            )
          }
        </Load>
      </Prose>
    </Prose>
  )
}

const WEEK = 7 * 86_400_000

function Kpis({ members, manager }: { members: Member[]; manager: boolean }) {
  const joined = members.filter((m) => !m.invited)
  const here = joined.filter((m) => m.online)
  const week = joined.filter(
    (m) =>
      m.online || (m.lastSeenAt && Date.parse(m.lastSeenAt) >= now() - WEEK),
  )
  const invited = members.filter((m) => m.invited)
  return (
    <Prose>
      <StatTile
        icon={Person}
        label="Here now"
        value={here.length + ' of ' + joined.length}
        meter={
          <TickMeter
            value={here.length}
            max={Math.max(1, joined.length)}
            label={`${here.length} of ${joined.length} here now`}
          />
        }
        foot={
          here.length
            ? here
                .map((m) => m.name.split(' ')[0])
                .slice(0, 3)
                .join(', ') +
              (here.length > 3 ? ` and ${here.length - 3} more` : '')
            : 'No one right now'
        }
      />
      {/* Last activity and invitations are for owners and admins (Accounts' members page): a member is not shown counts built without them. */}
      {manager ? (
        <StatTile
          icon={Clock}
          label="Around this week"
          value={week.length}
          foot={
            joined.length - week.length
              ? `${joined.length - week.length} not seen in a week`
              : 'Everyone'
          }
        />
      ) : null}
      {manager ? (
        <StatTile
          icon={Mail}
          label="Invitations waiting"
          value={invited.length}
          foot={
            invited.length
              ? 'Resend or cancel them in Accounts'
              : 'Everyone invited has joined'
          }
        />
      ) : null}
    </Prose>
  )
}

function Who({ m, onOpen }: { m: Member; onOpen: () => void }) {
  return (
    <Control variant="ghost" type="button" onClick={onOpen}>
      {/* Presence is the one dot the app draws, and only for a person (owner's rule). */}
      <Avatar
        actor={{ type: 'user', name: m.name }}
        size={28}
        online={m.invited ? undefined : m.online}
      />
      <span>
        <Text as="span">{m.name}</Text>
        <Text as="span" color="supporting">
          {m.email}
        </Text>
      </span>
    </Control>
  )
}

function TeamChips({
  ids,
  names,
}: {
  ids: string[]
  names: Map<string, string>
}) {
  if (!ids.length)
    return (
      <Text as="span" color="supporting">
        No team
      </Text>
    )
  return (
    <span>
      {ids.slice(0, 2).map((id) => (
        <span key={id}>
          <Badge>{names.get(id) ?? 'A removed team'}</Badge>
        </span>
      ))}
      {ids.length > 2 ? (
        <Text as="span" color="supporting">
          +{ids.length - 2}
        </Text>
      ) : null}
    </span>
  )
}

function People({
  members,
  teams,
  manage,
  manager,
}: {
  members: Member[]
  teams: Team[]
  manage: string
  manager: boolean
}) {
  const [params, setParams] = useSearchParams()
  const [team, setTeam] = useState('any')
  const names = useMemo(
    () => new Map(teams.map((t) => [t.id, t.name])),
    [teams],
  )
  const narrowed = useMemo(
    () =>
      members.filter(
        (m) =>
          team === 'any' ||
          (team === 'none' ? !m.teams.length : m.teams.includes(team)),
      ),
    [members, team],
  )
  const l = useListing(narrowed, {
    tabs: TABS,
    initial: 'all' as Tab,
    text: (m) =>
      `${m.name} ${m.email} ${ROLE[m.role]} ${m.teams.map((t) => names.get(t) ?? '').join(' ')}`,
    size: 10,
  })
  const focus = params.get('member')
  const open = focus ? (members.find((m) => m.id === focus) ?? null) : null
  const show = (m: Member) => setParams({ member: m.id })
  const columns: Column<Member>[] = [
    {
      key: 'who',
      header: 'Person',
      cell: (m) => <Who m={m} onOpen={() => show(m)} />,
    },
    {
      key: 'teams',
      header: 'Teams',
      cell: (m) => <TeamChips ids={m.teams} names={names} />,
    },
    {
      key: 'role',
      header: 'Role',
      cell: (m) =>
        m.role === 'member' ? (
          <Text as="span" color="supporting">
            Member
          </Text>
        ) : (
          <Badge tone="accent">{ROLE[m.role]}</Badge>
        ),
    },
    {
      key: 'seen',
      header: 'Around',
      cell: (m) => (
        <Text as="span" color="supporting">
          {presence(m)}
        </Text>
      ),
    },
    {
      key: 'menu',
      header: 'Actions',

      cell: (m) => (
        <RowMenu
          label={`Actions for ${m.name}`}
          items={[
            { label: 'Details', onSelect: () => show(m) },
            ...(!manager
              ? []
              : m.invited
                ? [{ label: 'Resend or cancel in Accounts', href: manage }]
                : [
                    { label: 'Change role in Accounts', href: manage },
                    { label: 'Change teams in Accounts', href: manage },
                  ]),
            {
              label: 'Copy email',
              onSelect: () => void navigator.clipboard?.writeText(m.email),
            },
          ]}
        />
      ),
    },
  ]
  return (
    <Section title="People" meta={peopleLine(memberCounts(members, teams))}>
      <Prose>
        <Segmented
          label="People by presence and role"
          value={l.tab}
          onChange={l.setTab}
          options={(Object.keys(TABS) as Tab[]).map((t) => ({
            value: t,
            label: TAB_LABEL[t],
            count: l.count(t),
          }))}
        />
        <Prose>
          <SearchField label="Search people" value={l.q} onChange={l.setQ} />
          <FilterMenu
            label="Team"
            value={team}
            options={[
              { value: 'any', label: 'Every team' },
              ...teams.map((t) => ({ value: t.id, label: t.name })),
              { value: 'none', label: 'No team' },
            ]}
            onChange={(v) => {
              setTeam(v)
              l.reset()
            }}
          />
        </Prose>
      </Prose>
      {l.shown.length ? (
        <DataTable
          label="People"
          columns={columns}
          rows={l.shown}
          rowKey={(m) => m.id}
        />
      ) : (
        <EmptyNote>
          {l.q
            ? `No one matches “${l.q}”.`
            : l.tab === 'here'
              ? 'No one is here right now.'
              : `No one here is ${TAB_LABEL[l.tab].toLowerCase()}.`}
        </EmptyNote>
      )}
      <TableFoot
        shown={l.shown.length}
        total={l.rows.length}
        note="Roles and teams change in Accounts"
        page={l.page}
        pages={l.pages}
        onPage={l.setPage}
      />
      <MemberSheet
        m={open}
        names={names}
        manage={manage}
        onClose={() => setParams({}, { replace: true })}
      />
    </Section>
  )
}

function MemberSheet({
  m,
  names,
  manage,
  onClose,
}: {
  m: Member | null
  names: Map<string, string>
  manage: string
  onClose: () => void
}) {
  const { viewer } = useShell()
  return (
    <Sheet
      open={m !== null}
      onClose={onClose}
      title={m?.name ?? 'Person'}
      footer={
        m && viewer?.workspace.role !== 'member' ? (
          <Control asChild variant="primary">
            <a href={manage}>
              {m.invited
                ? 'Resend or cancel in Accounts'
                : 'Manage in Accounts'}
            </a>
          </Control>
        ) : null
      }
    >
      {m ? (
        <>
          <Facts
            rows={[
              ['Email', <span key="e">{m.email}</span>],
              ['Role', ROLE[m.role]],
              ...(presence(m)
                ? ([['Around', presence(m)]] as [string, string][])
                : []),
              ...(m.lastSeenAt && !m.online
                ? ([['Last seen', stamp(m.lastSeenAt)]] as [string, string][])
                : []),
              [
                'Teams',
                m.teams.length
                  ? m.teams
                      .map((t) => names.get(t) ?? 'A removed team')
                      .join(', ')
                  : 'No team',
              ],
            ]}
          />
        </>
      ) : null}
    </Sheet>
  )
}

/** "5 teams, 1 with no one yet". */
const teamsLine = (c: ReturnType<typeof memberCounts>) =>
  `${n(c.teams, 'team', 'teams')}${c.emptyTeams ? `, ${c.emptyTeams} with no one yet` : ''}`

function Teams({
  members,
  teams,
  manage,
}: {
  members: Member[]
  teams: Team[]
  manage: string
}) {
  if (!teams.length) return null
  return (
    <Section title="Teams" meta={teamsLine(memberCounts(members, teams))}>
      <ListGroup>
        {teams.map((t) => {
          const in_ = members.filter((m) => m.teams.includes(t.id))
          const here = in_.filter((m) => m.online).length
          return (
            <ListGroup.Item key={t.id}>
              <Prose>
                <span>
                  <Text as="span">{t.name}</Text>
                  <Text as="span" color="supporting">
                    {in_.length
                      ? `${in_.length} ${in_.length === 1 ? 'person' : 'people'}${here ? `, ${here} here now` : ''}`
                      : 'No one yet'}
                  </Text>
                </span>
                <span aria-hidden>
                  {in_.slice(0, 4).map((m) => (
                    <Avatar
                      key={m.id}
                      actor={{ type: 'user', name: m.name }}
                      size={22}
                    />
                  ))}
                </span>
                <InlineLink href={manage}>Manage</InlineLink>
              </Prose>
            </ListGroup.Item>
          )
        })}
      </ListGroup>
    </Section>
  )
}
