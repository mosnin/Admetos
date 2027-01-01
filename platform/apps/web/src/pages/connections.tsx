import { Button as Control } from '@orbit/core/screens/button-clean'
import { Prose } from '@apollo/src/components/docs/Section'
import { Text, ListGroup } from '@orbit/core'
// Screen: a person asks "what can my agents reach, and is it working?". Primary: connect a tool.
// Connecting and managing happen on Accounts (ADR 0035 decision 7: the secret-collecting flow is the
// issuer's), so every change here is a link there; this screen is the overview, one table and a sheet.
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { ClientError } from '../client/port'
import type { Connection, SlackChannelsPage } from '../client/types'
import { Orb } from '../components/agent'
import { BrandLogo } from '../components/brand-logo'
import {
  Bot as Agents,
  CircleCheck as CheckCircle,
  Clock,
  WorkspacePlug as Plug,
  CircleError as ErrorCircle,
  CircleSubtract as Stopped,
  TriangleAlert as Warning,
} from '@orbit/core/icons'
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
import {
  Avatar,
  Badge,
  type BadgeTone,
  Button,
  Empty,
  Segmented,
} from '../components/ui'
import { useClient, useOnline, useResource } from '../lib/data'
import { appName, relative, stamp } from '../lib/format'
import { accountsUrl } from '../lib/links'
import {
  type SlackDraft,
  slackDraftAfterError,
  slackDraftChanged,
  toggleSlackDraft,
} from '../lib/slack-draft'
import { useShell } from '../shell'
import { EmptyNote } from '../components/page'
import { Sheet } from '../components/sheet'

const STATUS: Record<
  Connection['status'],
  { word: string; tone: BadgeTone; icon: typeof CheckCircle }
> = {
  active: { word: 'Working', tone: 'live', icon: CheckCircle },
  pending: { word: 'Not finished', tone: 'warn', icon: Clock },
  failed: { word: 'Needs a look', tone: 'danger', icon: ErrorCircle },
  revoked: { word: 'Revoked', tone: 'muted', icon: Stopped },
}

export function grantLine(c: Connection): string {
  if (!c.grants.length) return 'No one may use it yet'
  if (c.grants.some((g) => g.kind === 'members'))
    return 'Everyone in the workspace'
  const names = c.grants.map((g) => g.name)
  return names.length > 2
    ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
    : names.join(' and ')
}

/** The line under the title: how many, what is broken, how many agents reach through them. */
export function connectionsSummary(list: Connection[]): string {
  if (!list.length) return 'Nothing connected yet'
  const n = (s: Connection['status']) =>
    list.filter((c) => c.status === s).length
  const agents = new Set(
    list
      .filter((c) => c.status === 'active')
      .flatMap((c) =>
        c.grants.filter((g) => g.kind === 'agent').map((g) => g.id),
      ),
  ).size
  return [
    `${list.length} ${list.length === 1 ? 'connection' : 'connections'}`,
    n('failed')
      ? `${n('failed')} ${n('failed') === 1 ? 'needs' : 'need'} a look`
      : null,
    n('pending') ? `${n('pending')} not finished` : null,
    `${agents} ${agents === 1 ? 'agent reaches' : 'agents reach'} through them`,
  ]
    .filter(Boolean)
    .join(' · ')
}

type Tab = 'all' | 'working' | 'attention' | 'revoked'
const TABS: Record<Tab, (c: Connection) => boolean> = {
  all: () => true,
  working: (c) => c.status === 'active',
  attention: (c) => c.status === 'failed' || c.status === 'pending',
  revoked: (c) => c.status === 'revoked',
}
const TAB_LABEL: Record<Tab, string> = {
  all: 'All',
  working: 'Working',
  attention: 'Needs a look',
  revoked: 'Revoked',
}

export function ConnectionsPage() {
  const { viewer } = useShell()
  const r = useResource('connections', (c) => c.connections())
  const manage = viewer
    ? accountsUrl(viewer.workspace, 'connections')
    : undefined
  const connect = (
    <Control asChild variant="primary">
      <a href={manage}>Connect a tool</a>
    </Control>
  )
  return (
    <Prose>
      <Prose>
        <PageHead
          title="Connections"
          sub={
            r.status === 'ready' && r.data.length
              ? connectionsSummary(r.data)
              : ' '
          }
          actions={r.status === 'ready' && !r.data.length ? null : connect}
        />
        <Load r={r} rows={6}>
          {(list) =>
            list.length ? (
              <>
                <Kpis list={list} />
                <Table
                  list={list}
                  solo={viewer?.workspace.personal ?? true}
                  manage={manage ?? '#'}
                />
              </>
            ) : (
              <Empty title="Nothing connected yet" action={connect}>
                Connect GitHub, Vercel, Cloudflare, Gmail and more. You choose
                which agents may use each one.
              </Empty>
            )
          }
        </Load>
      </Prose>
    </Prose>
  )
}

function Kpis({ list }: { list: Connection[] }) {
  const working = list.filter((c) => c.status === 'active')
  const attention = list.filter(
    (c) => c.status === 'failed' || c.status === 'pending',
  )
  const agentIds = new Set(
    working.flatMap((c) =>
      c.grants.filter((g) => g.kind === 'agent').map((g) => g.id),
    ),
  )
  const everyone = working.filter((c) =>
    c.grants.some((g) => g.kind === 'members'),
  ).length
  const idle = working.filter((c) => !c.grants.length)
  return (
    <Prose>
      <StatTile
        icon={Plug}
        label="Working"
        value={working.length + ' of ' + list.length}
        meter={
          <TickMeter
            value={working.length}
            max={list.length}
            label={`${working.length} of ${list.length} working`}
          />
        }
        foot={
          list.length - working.length
            ? `${list.length - working.length} not working`
            : 'All of them'
        }
      />
      <StatTile
        icon={Warning}
        label="Needs a look"
        value={attention.length}
        foot={
          attention.length
            ? attention
                .map((c) => `${c.label} ${STATUS[c.status].word.toLowerCase()}`)
                .join(', ')
            : 'Nothing is broken'
        }
      />
      <StatTile
        icon={Agents}
        label="Agents with access"
        value={agentIds.size}
        foot={
          everyone
            ? `${everyone} open to everyone in the workspace`
            : 'Each one granted by name'
        }
      />
      <StatTile
        icon={Clock}
        label="Not used by anyone"
        value={idle.length}
        foot={
          idle.length
            ? `${idle.map((c) => c.label).join(', ')}: grant it or remove it`
            : 'Every working connection is granted'
        }
      />
    </Prose>
  )
}

function Grantees({ c }: { c: Connection }) {
  const agents = c.grants.filter((g) => g.kind === 'agent')
  return (
    <span>
      {agents.length ? (
        <span aria-hidden>
          {agents.slice(0, 3).map((g) => (
            <Orb key={g.id} agent={{ id: g.id }} size={20} />
          ))}
        </span>
      ) : null}
      <Text as="span" color="supporting">
        {grantLine(c)}
      </Text>
    </span>
  )
}

function Table({
  list,
  solo,
  manage,
}: {
  list: Connection[]
  solo: boolean
  manage: string
}) {
  const [params, setParams] = useSearchParams()
  const [owner, setOwner] = useState<'any' | Connection['owner']>('any')
  const narrowed = useMemo(
    () => list.filter((c) => owner === 'any' || c.owner === owner),
    [list, owner],
  )
  const l = useListing(narrowed, {
    tabs: TABS,
    initial: 'all' as Tab,
    text: (c) =>
      `${c.label} ${c.account ?? ''} ${c.toolkit} ${c.grants.map((g) => g.name).join(' ')}`,
    size: 10,
  })
  const focus = params.get('connection')
  const open = focus ? (list.find((c) => c.id === focus) ?? null) : null
  const show = (c: Connection) => setParams({ connection: c.id })
  const columns: Column<Connection>[] = [
    {
      key: 'tool',
      header: 'Connection',

      cell: (c) => (
        <Control variant="ghost" type="button" onClick={() => show(c)}>
          <BrandLogo brand={c.toolkit} size={28} />
          <span>
            <Text as="span">{c.label}</Text>
            <Text as="span" color="supporting">
              {c.account ?? 'No account yet'}
            </Text>
          </span>
        </Control>
      ),
    },
    { key: 'who', header: 'Who may use it', cell: (c) => <Grantees c={c} /> },
    ...(solo
      ? []
      : [
          {
            key: 'owner',
            header: 'Owner',
            cell: (c: Connection) => (
              <Text as="span" color="supporting">
                {c.owner === 'me' ? 'You' : 'Workspace'}
              </Text>
            ),
          } satisfies Column<Connection>,
        ]),
    {
      key: 'status',
      header: 'Status',
      cell: (c) => (
        <Badge tone={STATUS[c.status].tone} icon={STATUS[c.status].icon}>
          {STATUS[c.status].word}
        </Badge>
      ),
    },
    {
      key: 'since',
      header: 'Connected',
      cell: (c) => (
        <Text as="span" color="supporting">
          {relative(c.connectedAt)}
        </Text>
      ),
    },
    {
      key: 'menu',
      header: 'Actions',

      cell: (c) => (
        <RowMenu
          label={`Actions for ${c.label}`}
          items={[
            { label: 'Details', onSelect: () => show(c) },
            {
              label:
                c.status === 'failed'
                  ? 'Reconnect in Accounts'
                  : c.status === 'pending'
                    ? 'Finish in Accounts'
                    : 'Manage in Accounts',
              href: manage,
            },
            {
              label: 'Copy connection id',
              onSelect: () => void navigator.clipboard?.writeText(c.id),
            },
          ]}
        />
      ),
    },
  ]
  return (
    <Section
      title="Every connection"
      meta={`Showing ${l.shown.length} of ${l.rows.length}`}
    >
      <Prose>
        <Segmented
          label="Connections by state"
          value={l.tab}
          onChange={l.setTab}
          options={(Object.keys(TABS) as Tab[]).map((t) => ({
            value: t,
            label: TAB_LABEL[t],
            count: l.count(t),
          }))}
        />
        <Prose>
          <SearchField
            label="Search connections"
            value={l.q}
            onChange={l.setQ}
          />
          {solo ? null : (
            <FilterMenu
              label="Owner"
              value={owner}
              options={[
                { value: 'any', label: 'Any owner' },
                { value: 'me', label: 'Yours' },
                { value: 'workspace', label: "The workspace's" },
              ]}
              onChange={(v) => {
                setOwner(v)
                l.reset()
              }}
            />
          )}
        </Prose>
      </Prose>
      {l.shown.length ? (
        <DataTable
          label="Connections"
          columns={columns}
          rows={l.shown}
          rowKey={(c) => c.id}
        />
      ) : (
        <EmptyNote>
          {l.q
            ? `No connection matches “${l.q}”.`
            : `No connection is ${TAB_LABEL[l.tab].toLowerCase()}.`}
        </EmptyNote>
      )}
      <TableFoot
        shown={l.shown.length}
        total={l.rows.length}
        note="Secrets stay in Accounts; agents never see them"
        page={l.page}
        pages={l.pages}
        onPage={l.setPage}
      />
      <Sheet
        open={open !== null}
        onClose={() => setParams({}, { replace: true })}
        title={
          open
            ? `${open.label}${open.account ? `, ${open.account}` : ''}`
            : 'Connection'
        }
        footer={
          open ? (
            <Control asChild variant="primary">
              <a href={manage}>
                {open.status === 'failed'
                  ? 'Reconnect in Accounts'
                  : open.status === 'pending'
                    ? 'Finish in Accounts'
                    : 'Manage in Accounts'}
              </a>
            </Control>
          ) : null
        }
      >
        {open ? (
          <>
            <Facts
              rows={[
                [
                  'Status',
                  <Badge
                    key="s"
                    tone={STATUS[open.status].tone}
                    icon={STATUS[open.status].icon}
                  >
                    {STATUS[open.status].word}
                  </Badge>,
                ],
                [
                  'Tool',
                  <span key="t">
                    <BrandLogo brand={open.toolkit} size={20} />
                    {open.label}
                    {open.provider === 'composio' ? (
                      <Text as="span" color="supporting">
                        through Composio
                      </Text>
                    ) : null}
                  </span>,
                ],
                ['Account', open.account ?? 'Not chosen yet'],
                ['Owner', open.owner === 'me' ? 'You' : 'The workspace'],
                ['Connected', stamp(open.connectedAt)],
                ['Id', <code key="i">{open.id}</code>],
              ]}
            />
            <Prose>
              <Text as="h3" variant="heading-xs">
                Who may use it
              </Text>
            </Prose>
            {open.grants.length ? (
              <ListGroup>
                {open.grants.map((g) => (
                  <ListGroup.Item key={`${g.kind}:${g.id}`}>
                    <Prose>
                      {g.kind === 'agent' ? (
                        <Orb agent={{ id: g.id }} size={24} />
                      ) : g.kind === 'person' ? (
                        <Avatar
                          actor={{ type: 'user', name: g.name }}
                          size={24}
                        />
                      ) : g.kind === 'app' ? (
                        <BrandLogo brand={g.id} size={24} />
                      ) : (
                        <Avatar
                          actor={{ type: 'user', name: g.name }}
                          size={24}
                        />
                      )}
                      <span>
                        <Text as="span">{g.name}</Text>
                        <Text as="span" color="supporting">
                          {g.kind === 'agent'
                            ? 'Agent'
                            : g.kind === 'person'
                              ? 'Person'
                              : g.kind === 'app'
                                ? `Product: ${appName(g.id)}`
                                : 'Every member'}
                        </Text>
                      </span>
                    </Prose>
                  </ListGroup.Item>
                ))}
              </ListGroup>
            ) : (
              <EmptyNote>
                No one may use it yet. Grant it to an agent in Accounts.
              </EmptyNote>
            )}
            {open.toolkit === 'slack' &&
            open.owner === 'me' &&
            open.status === 'active' ? (
              <SlackChannels key={open.id} id={open.id} />
            ) : null}
          </>
        ) : null}
      </Sheet>
    </Section>
  )
}

/**
 * Which channels of the viewer's own Slack link become knowledge (ADR 0069). Only on their own active link;
 * nothing is chosen until they choose. Slack lists only the channels they can read, a page at a time.
 */
function SlackChannels({ id }: { id: string }) {
  const client = useClient()
  const online = useOnline()
  const r = useResource(`slack-channels:${id}`, (c) => c.slackChannels(id))
  const [more, setMore] = useState<{
    channels: SlackChannelsPage['channels']
    next: string | null
  } | null>(null)
  const [draft, setDraft] = useState<SlackDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const page = r.status === 'ready' ? r.data : null
  const selected = draft?.channels ?? page?.selected ?? []
  const dirty = page !== null && slackDraftChanged(draft, page)
  const next = more ? more.next : (page?.next ?? null)
  const toggle = (ch: string) =>
    page && setDraft(toggleSlackDraft(draft, page, ch))
  const showMore = async () => {
    if (!next) return
    setBusy(true)
    setError(null)
    try {
      const p = await client.slackChannels(id, next)
      setMore({
        channels: [...(more?.channels ?? []), ...p.channels],
        next: p.next,
      })
    } catch {
      setError('That did not go through. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const save = async () => {
    if (!page || draft === null) return
    setBusy(true)
    setError(null)
    try {
      // The revision the draft started on, never the page's: a refresh since then must not let it overwrite.
      const choice = await client.chooseSlackChannels(
        id,
        draft.channels,
        draft.revision,
      )
      r.set({
        ...page,
        ...choice,
        channels: page.channels.map((c) => ({
          ...c,
          selected: choice.selected.includes(c.id),
        })),
      })
      setDraft(null)
    } catch (err) {
      setError('That did not go through. Try again.')
      setDraft(
        slackDraftAfterError(
          draft,
          err instanceof ClientError ? err.code : undefined,
        ),
      )
      r.reload()
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Prose>
        <Prose>
          <Text as="h3" variant="heading-xs">
            Channels
          </Text>
          {page ? <Prose>{selected.length} selected</Prose> : null}
        </Prose>
        {dirty ? (
          <Prose>
            <Button
              variant="primary"
              size="sm"
              disabled={busy || !online}
              onClick={save}
            >
              Save
            </Button>
          </Prose>
        ) : null}
      </Prose>
      {error ? (
        <Text as="p" role="alert">
          {error}
        </Text>
      ) : null}
      <Load r={r} rows={4}>
        {(p) => {
          const channels = [
            ...p.channels,
            ...(more?.channels ?? []).filter(
              (c) => !p.channels.some((x) => x.id === c.id),
            ),
          ]
          // Chosen once, readable no longer: no page lists them, so they are drawn here for the owner to drop.
          const unavailable = p.selected.filter(
            (ch) =>
              !p.readable.includes(ch) && !channels.some((c) => c.id === ch),
          )
          return channels.length || unavailable.length || next ? (
            <div role="group" aria-label="Slack channels">
              <ListGroup>
                {unavailable.map((ch) => {
                  const on = selected.includes(ch)
                  return (
                    <ListGroup.Item key={ch}>
                      <Prose>
                        <Control
                          variant="ghost"
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          disabled={busy || !online}
                          onClick={() => toggle(ch)}
                        >
                          <span>
                            <Text as="span">Unavailable</Text>
                          </span>
                          {on ? (
                            <Text as="span" color="supporting">
                              Selected
                            </Text>
                          ) : null}
                        </Control>
                      </Prose>
                    </ListGroup.Item>
                  )
                })}
                {channels.map((c) => {
                  const on = selected.includes(c.id)
                  return (
                    <ListGroup.Item key={c.id}>
                      <Prose>
                        <Control
                          variant="ghost"
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          disabled={busy || !online}
                          onClick={() => toggle(c.id)}
                        >
                          <span>
                            <Text as="span">{`#${c.name}`}</Text>
                          </span>
                          {on ? (
                            <Text as="span" color="supporting">
                              Selected
                            </Text>
                          ) : null}
                        </Control>
                      </Prose>
                    </ListGroup.Item>
                  )
                })}
                {next ? (
                  <ListGroup.Item>
                    <Prose>
                      <Button
                        size="sm"
                        disabled={busy || !online}
                        onClick={showMore}
                      >
                        Show more
                      </Button>
                    </Prose>
                  </ListGroup.Item>
                ) : null}
              </ListGroup>
            </div>
          ) : (
            <EmptyNote>You are in no Slack channels.</EmptyNote>
          )
        }}
      </Load>
    </>
  )
}
