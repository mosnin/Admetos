import { useCallback, useEffect, useRef, useState } from 'react'
import { InlineLink, ListGroup, Text } from '@orbit/core'
import { Button } from '@orbit/core/screens/button-clean'
import { EmptyState } from '@orbit/core/screens/empty-state-clean'
import { Dialog, AlertDialog } from '@orbit/core/screens/dialog-clean'
import { SegmentedControl } from '@orbit/core/screens/segmented-control-clean'
import { TextField } from '@orbit/core/screens/text-field-clean'
import { TextArea } from '@orbit/core/screens/text-area-clean'
import { Badge } from '@orbit/core/screens/badge-clean'
import { Avatar } from '@orbit/core/screens/avatar-clean'
import { DataTable } from '@orbit/core/screens/data-table-clean'
import AgentBoard from '@orbit/core/screens/agent-board-clean'
import DotLoader from '@orbit/core/bencho/dot-loader'
import { Prose, Section } from '@apollo/src/components/docs/Section'
import { WorkspaceTrend } from '@apollo/src/components/chart-recipes/workspace'
import {
  Workspace,
  Screen,
  Standalone,
  Action,
  icons,
  mount,
} from '../../apollo/screen'
import { Editor } from './editor'
import { Integrations } from './integrations'
import { load, agents, turns, request, issue, org, example } from './api'
import {
  type Cloud,
  type Agent,
  type EventRow,
  type Run,
  reviewable,
  status,
  titleCase,
  series,
  triggerName,
  date,
  money,
  relatedRun,
  elapsed,
  seconds,
  newest,
} from './model'

const nav = {
  home: 'Home',
  agents: 'Agents',
  telemetry: 'Telemetry',
  evaluations: 'Evaluations',
  access: 'Access',
  integrations: 'Integrations',
  usage: 'Usage & billing',
}
type Page = keyof typeof nav
const route = (): Page =>
  Object.hasOwn(nav, location.hash.slice(1))
    ? (location.hash.slice(1) as Page)
    : location.hash === '#runs'
      ? 'telemetry'
      : 'home'
const format = (n: number) => n.toLocaleString('en-US')
const when = (ms: number) => date(new Date(ms).toISOString(), true)
const buttonLabel = (a: Agent) =>
  a.state === 'draft' ? 'Activate' : a.state === 'active' ? 'Pause' : 'Resume'
type View = {
  panel:
    | 'details'
    | 'edit'
    | 'new'
    | 'run'
    | 'event'
    | 'summon'
    | 'stop'
    | 'evaluation'
    | 'principal'
    | 'skills'
  id?: string
}
function storageSize(bytes: number) {
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log2(Math.max(1, bytes)) / 10)))
  return (bytes / 1024 ** unit).toLocaleString(undefined, {maximumFractionDigits: 1}) + ' ' + ['B','KiB','MiB','GiB','TiB'][unit]
}

function App() {
  const [data, set] = useState<Cloud>(),
    [error, fail] = useState(''),
    [busy, lock] = useState(false)
  const current = useRef(0)
  const refresh = useCallback(async () => {
    const token = ++current.current
    lock(true)
    try {
      const result = await load()
      if (token === current.current) {
        set(result)
        fail('')
      }
    } catch (e) {
      if (token === current.current) {
        fail(issue(e))
        set(undefined)
      }
    } finally {
      if (token === current.current) lock(false)
    }
  }, [])
  useEffect(() => {
    void Promise.resolve().then(refresh)
    const update = (e: PageTransitionEvent) => {
      if (e.persisted) void refresh()
    }
    addEventListener('pageshow', update)
    return () => removeEventListener('pageshow', update)
  }, [refresh])
  return data ? (
    <Home data={data} refresh={refresh} loading={busy} />
  ) : (
    <Screen>
      <Standalone>
        {error ? (
          <EmptyState
            title="Agent Cloud"
            text={error}
            action={<Button onClick={refresh}>Retry</Button>}
          />
        ) : (
          <DotLoader />
        )}
        {error && !example && (
          <InlineLink href="/dashboard/workspaces">
            Choose another workspace
          </InlineLink>
        )}
      </Standalone>
    </Screen>
  )
}

function Vote({ x }: { x: EventRow }) {
  const [state, set] = useState('checking')
  useEffect(() => {
    let alive = true
    request(
      '/company/state?org=' +
        org +
        '&approval=' +
        encodeURIComponent(x.approval!),
    )
      .then((d) => {
        if (alive) set(d.available ? 'review' : d.status)
      })
      .catch(() => {
        if (alive) set('Unavailable')
      })
    return () => {
      alive = false
    }
  }, [x])
  return state === 'review' ? (
    <Action
      href={
        '/l/' +
        encodeURIComponent('urn:admetos:govern:call_approval:' + x.approval)
      }
    >
      Review in Govern
    </Action>
  ) : (
    <Text role="status">{titleCase(state)}</Text>
  )
}

function Skills({
  a,
  busy,
  command,
}: {
  a: Agent
  busy: boolean
  command: (c: Record<string, unknown>) => void
}) {
  type Offer = {
    proposal: { id: string; state: string; expiresAt: string }
    skillMd: string
    tainted: boolean
  }
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const [offers, set] = useState<Offer[]>(),
    [err, fail] = useState(false)
  useEffect(() => {
    let current = true
    agents({ op: 'proposals', id: a.id })
      .then((v) => {
        if (current) set((v as { proposals: Offer[] }).proposals)
      })
      .catch(() => {
        if (current) fail(true)
      })
    return () => {
      current = false
    }
  }, [a])

  if (err) return <Text role="alert">Couldn’t load proposals.</Text>
  if (!offers) return <DotLoader />
  if (!offers.length) return <EmptyState title="No proposals" />
  return (
    <ListGroup>
      {offers.map((o) => (
        <ListGroup.Item key={o.proposal.id}>
          <Prose>
            <Text>{o.skillMd}</Text>
            {o.tainted && <Text>Includes external input.</Text>}
            {o.proposal.state === 'offered' &&
            Date.parse(o.proposal.expiresAt) > now ? (
              (['accept', 'dismiss'] as const).map((decision) => (
                <Button
                  key={decision}
                  disabled={busy}
                  variant={decision === 'accept' ? 'primary' : 'secondary'}
                  onClick={() =>
                    command({
                      op: 'decide',
                      id: a.id,
                      proposal: o.proposal.id,
                      decision,
                    })
                  }
                >
                  {titleCase(decision)}
                </Button>
              ))
            ) : (
              <Text>
                {o.proposal.state === 'offered'
                  ? 'Expired'
                  : titleCase(o.proposal.state)}
              </Text>
            )}
          </Prose>
        </ListGroup.Item>
      ))}
    </ListGroup>
  )
}

function Home({
  data: d,
  refresh,
  loading,
}: {
  data: Cloud
  refresh: () => Promise<void>
  loading: boolean
}) {
  const [page, selectPage] = useState(route)
  const [view, open] = useState<View>()
  const [notice, tell] = useState('')
  const [err, fail] = useState('')
  const [busy, lock] = useState(false)
  const [q, search] = useState('')
  const [scope, filter] = useState('all')
  const [more, append] = useState<Run[]>([])
  const all = d.residents
  const runtime = d.sources.runtime
  const pending = d.items.filter(reviewable)
  const library = (query: Record<string, string> = {}) => {
    const params = new URLSearchParams(query)
    if (d.workspace.id) params.set('workspace', d.workspace.id)
    return '/dashboard/files' + (params.size ? '?' + params : '')
  }
  const base = '/orgs/' + org
  const agentPage = '/dashboard/agents?org=' + org
  const productPage = '/dashboard/products?org=' + org
  const a = all.find((item) => item.id === view?.id)
  const ev = d.items.find((item) => item.id === view?.id)
  const assessment = d.evaluations?.entries.find((item) => item.id === view?.id)
  const principal = d.registry?.entries.find((item) => item.id === view?.id)
  const runs = [
    ...new Map([...d.runs, ...more].map((r) => [r.turn.id, r])).values(),
  ].sort(newest)
  const run = runs.find((r) => r.turn.id === view?.id)
  function show(next?: View) {
    fail('')
    tell('')
    open(next)
  }
  useEffect(() => {
    const apply = () => {
      selectPage(route())
      open(undefined)
      fail('')
      tell('')
      search('')
      filter('all')
    }
    addEventListener('hashchange', apply)
    return () => removeEventListener('hashchange', apply)
  }, [])
  useEffect(() => {
    document.title = nav[page] + ' · ' + d.workspace.name + ' · Admetos'
  }, [page, d.workspace.name])
  useEffect(() => {
    if (view || busy || loading || !runtime || example) return
    const timer = setInterval(
      () => {
        if (!document.hidden) void refresh()
      },
      all.some((a) => a.running || a.pending) ? 8000 : 60000,
    )
    return () => clearInterval(timer)
  }, [view, busy, loading, runtime, all, refresh])
  useEffect(() => {
    if (!a || view?.panel !== 'details' || example) return
    let stale = false
    turns(a.id)
      .then((rows) => {
        if (!stale) append(rows)
      })
      .catch(() => {
        if (!stale) fail('Couldn’t load this agent’s runs.')
      })
    return () => {
      stale = true
    }
  }, [a, view?.panel])
  async function command(body: Record<string, unknown>) {
    if (loading || busy) return
    lock(true)
    fail('')
    tell('')
    try {
      const reply = (await agents(body)) as {
        resident?: Agent
        queued?: boolean
      }
      const id = reply.resident?.id ?? String(body.id)
      await refresh()
      append([])
      open({ panel: 'details', id })
      tell(
        body.op === 'summon'
          ? reply.queued
            ? 'Run queued.'
            : 'Run wasn’t queued.'
          : body.op === 'create'
            ? 'Draft saved.'
            : 'Changes saved.',
      )
    } catch (e) {
      fail(issue(e))
    } finally {
      lock(false)
    }
  }
  const move = (a: Agent, move: string) =>
    command({ op: 'move', move, id: a.id, version: a.version })
  const match = (words: string) =>
    words.toLowerCase().includes(q.trim().toLowerCase())
  const avatar = (a: { id: string; name: string }) => (
    <Avatar name={a.name} seed={a.id} kind="agent" />
  )
  const inspect = (id: string) => show({ panel: 'details', id })
  const runName = (r: Run) => all.find((a) => a.id === r.agent)?.name ?? 'Agent'
  function events(items: EventRow[]) {
    return items.length ? (
      <ListGroup>
        {items.map((x) => (
          <ListGroup.Item key={x.id}>
            <Prose>
              <Text>{x.title}</Text>
              <Text color="supporting">
                {x.source} · {date(x.at, true)}
              </Text>
              <Button
                variant="secondary"
                onClick={() => show({ panel: 'event', id: x.id })}
              >
                {reviewable(x) ? 'Review request' : 'View details'}
              </Button>
            </Prose>
          </ListGroup.Item>
        ))}
      </ListGroup>
    ) : (
      <EmptyState title="No matching activity" />
    )
  }
  function history(rows: Run[]) {
    return rows.length ? (
      <ListGroup>
        {rows.map((r) => (
          <ListGroup.Item key={r.turn.id}>
            <Prose>
              <Text>
                {runName(r)} · {when(r.turn.startedAt)}
              </Text>
              <Badge>{titleCase(r.turn.state)}</Badge>
              <Text color="supporting">
                {r.turn.toolCalls} tool calls · {money(r.turn.micros)}
              </Text>
              <Button
                variant="secondary"
                onClick={() => show({ panel: 'run', id: r.turn.id })}
              >
                View run
              </Button>
            </Prose>
          </ListGroup.Item>
        ))}
      </ListGroup>
    ) : (
      <EmptyState title="No runs to show" />
    )
  }
  const people = all.filter(
    (a) => match(a.name) && (scope === 'all' || a.state === scope),
  )
  const registered = d.agents.filter((a) => match(a.name))
  const create =
    runtime && d.manager && !(d.incomplete && !all.length) ? (
      <Button onClick={() => show({ panel: 'new' })}>New agent</Button>
    ) : (
      <Action href={agentPage}>Manage agent access</Action>
    )
  const pages = [
    { label: nav.home, href: '#home', icon: icons.Home },
    ...(!example ? [
      { label: 'Files', href: library(), icon: icons.Folder },
      { label: 'Shared with me', href: library({view:'shared'}), icon: icons.Users },
      { label: 'App files', href: library({view:'apps'}), icon: icons.Grid2x2 },
      { label: 'Storage', href: library({view:'storage'}), icon: icons.Folder },
    ] : []),
    { label: nav.agents, href: '#agents', icon: icons.Bot },
    { label: nav.telemetry, href: '#telemetry', icon: icons.Clock },
    ...(d.sources.approvals
      ? [
          {
            label: 'Approvals',
            href: '/dashboard/approvals?org=' + org,
            icon: icons.ShieldCheck,
          },
        ]
      : []),
    ...(d.evaluations || d.manager
      ? [
          {
            label: nav.evaluations,
            href: '#evaluations',
            icon: icons.ShieldCheck,
          },
        ]
      : []),
    { label: nav.access, href: '#access', icon: icons.Users },
    {
      label: nav.integrations,
      href: '#integrations',
      icon: icons.WorkspacePlug,
    },
    ...(d.manager || d.billing
      ? [{ label: nav.usage, href: '#usage', icon: icons.CreditCard }]
      : []),
    ...(!example
      ? [
          { label: 'Products', href: productPage, icon: icons.Grid2x2 },
          {
            label: 'AI clients',
            href: '/mcp-keys?org=' + org,
            icon: icons.Key,
          },
          {
            label: 'Workspace overview',
            href: '/dashboard/overview?view=directory&org=' + org,
            icon: icons.Folder,
          },
          { label: 'Workspace settings', href: base, icon: icons.Settings },
        ]
      : []),
  ]
  const signIns = d.signIns && series(d.signIns, d.asOf, 30)
  const rowAgent = (e: EventRow) =>
    all.find(
      (a) =>
        a.id === e.agent ||
        a.urn === e.agent ||
        (!!a.agentId && a.agentId === e.agent),
    )
  const projects = Array.from(
    new Set(d.items.filter((x) => rowAgent(x)).map((x) => x.source)),
  )
  const updates = d.items
    .slice()
    .reverse()
    .flatMap((x) => {
      const agent = rowAgent(x)
      return agent
        ? [{ id: x.id, agent: agent.id, project: x.source, text: x.title }]
        : []
    })
  const searchBox = (
    <TextField
      type="search"
      value={q}
      placeholder="Search"
      aria-label={'Search ' + nav[page]}
      onChange={(e) => search(e.target.value)}
      clearable
    />
  )
  const decisionLink = '/dashboard/approvals?org=' + org

  return (
    <Workspace
      title={nav[page]}
      workspace={d.workspace.name}
      user={d.viewer ?? { name: 'My account', email: '' }}
      pages={pages}
      active={nav[page]}
      connected={(d.installations ?? []).map((x) => ({
        name: x.name,
        href:
          '/dashboard/products/' + encodeURIComponent(x.appId) + '?org=' + org,
      }))}
      actions={
        page === 'agents' ? (
          create
        ) : (
          <Button
            variant="secondary"
            disabled={loading || busy}
            onClick={() => {
              append([])
              void refresh()
            }}
          >
            Refresh
          </Button>
        )
      }
    >
      <Standalone wide={page !== 'integrations'}>
        {d.incomplete && (
          <Text role="status">
            Some run history is unavailable. Open an agent to check its latest
            runs.
          </Text>
        )}
        {page === 'home' && (
          <>
            {!example && (
              <Section title="Files">
                <Prose>
                  <InlineLink href={library()}>Open Files</InlineLink>
                  {d.files?.usage && (
                    <Text color="supporting">
                      {storageSize(d.files.usage.bytes)} of {storageSize(d.files.usage.quota)} used
                    </Text>
                  )}
                </Prose>
                {!!d.files?.recent?.length && (
                  <ListGroup>
                    {d.files.recent.map((file) => (
                      <ListGroup.Item key={file.urn}>
                        <InlineLink href={library({item:file.urn})}>{file.name}</InlineLink>
                        <Text color="supporting">{storageSize(file.bytes)}</Text>
                      </ListGroup.Item>
                    ))}
                  </ListGroup>
                )}
              </Section>
            )}
            {pending.length > 0 && (
              <Section title="Needs a decision">
                {events(pending)}
                <InlineLink href={decisionLink}>All approvals</InlineLink>
              </Section>
            )}
            {all.length > 0 && projects.length > 0 ? (
              <AgentBoard
                title="Agent activity"
                agents={all.map((a) => ({
                  id: a.id,
                  name: a.name,
                  logo: avatar(a),
                  status: a.running
                    ? 'working'
                    : a.health === 'failing'
                      ? 'failed'
                      : 'idle',
                }))}
                projects={projects.map((source) => {
                  const held = pending.find((p) => p.source === source)
                  return {
                    id: source,
                    name: source,
                    needs: held ? { text: held.title } : undefined,
                  }
                })}
                updates={updates}
                onOpen={(target) => {
                  if (target.kind === 'agent') return inspect(target.id)
                  if (target.kind === 'project') {
                    const x = d.items.find((x) => x.source === target.id)
                    if (x) show({ panel: 'event', id: x.id })
                  }
                }}
                onReview={(p) => {
                  const x = pending.find((x) => x.source === p.id)
                  if (x) show({ panel: 'event', id: x.id })
                }}
              />
            ) : all.length ? (
              <Section title="Latest runs">{history(runs.slice(0, 5))}</Section>
            ) : (
              <EmptyState
                title={
                  runtime
                    ? 'No agents running'
                    : d.agents.length
                      ? 'Registered agents'
                      : 'Set up an agent'
                }
                text={
                  runtime
                    ? 'Manage agent drafts and schedules in this workspace.'
                    : d.agents.length
                      ? d.agents.map((a) => a.name).join(', ')
                      : 'Register an identity or connect an AI client to this workspace.'
                }
                action={create}
              />
            )}
            {d.hasPoggle && (
              <Action
                href={'/dashboard/products/poggle?view=context&org=' + org}
              >
                Open build context
              </Action>
            )}
            {d.items.length > 0 && (
              <Section title="Recent activity">
                {events(d.items.slice(0, 5))}
                <InlineLink href="#telemetry">View telemetry</InlineLink>
              </Section>
            )}
            {signIns && (
              <Section title="Sign-ins" description="Last 30 days">
                <WorkspaceTrend
                  labels={signIns.map((s) => date(s.key))}
                  label="Sign-in attempts per day"
                  format={format}
                  series={[
                    {
                      label: 'Successful',
                      values: series(
                        d.signIns!.filter((e) => e.success),
                        d.asOf,
                        30,
                      ).map((row) => row.count),
                    },
                    {
                      label: 'Unsuccessful',
                      values: series(
                        d.signIns!.filter((e) => !e.success),
                        d.asOf,
                        30,
                      ).map((row) => row.count),
                    },
                  ]}
                />
              </Section>
            )}
          </>
        )}
        {page === 'agents' && (
          <>
            {searchBox}
            {runtime && (
              <Section title="Runtime">
                <SegmentedControl
                  aria-label="Agent state"
                  value={scope}
                  onChange={filter}
                  options={['all', 'active', 'paused', 'draft', 'stopped'].map(
                    (value) => ({ value, label: titleCase(value) }),
                  )}
                />
                {people.length ? (
                  <ListGroup>
                    {people.map((a) => (
                      <ListGroup.Item key={a.id}>
                        <Prose>
                          {avatar(a)}
                          <Text>{a.name}</Text>
                          <Badge>{status(a, d.asOf)}</Badge>
                          <Text color="supporting">
                            {triggerName(a.wakes[0], all)} · {a.model.model}
                          </Text>
                          <Button
                            variant="secondary"
                            onClick={() => inspect(a.id)}
                          >
                            View agent
                          </Button>
                        </Prose>
                      </ListGroup.Item>
                    ))}
                  </ListGroup>
                ) : (
                  <EmptyState title="No matching agents" />
                )}
              </Section>
            )}
            <Section title="Registered identities">
              {registered.length ? (
                <ListGroup>
                  {registered.map((a) => (
                    <ListGroup.Item key={a.id}>
                      <Prose>
                        {avatar(a)}
                        <Text>{a.name}</Text>
                        <Badge tone={a.revoked ? 'danger' : 'neutral'}>
                          {a.revoked ? 'Revoked' : 'Registered'}
                        </Badge>
                        {!example && (
                          <InlineLink
                            href={
                              agentPage + '&agent=' + encodeURIComponent(a.id)
                            }
                          >
                            Review access
                          </InlineLink>
                        )}
                      </Prose>
                    </ListGroup.Item>
                  ))}
                </ListGroup>
              ) : (
                <EmptyState title="No matching identities" />
              )}
              {!example && <Action href={agentPage}>Manage identities</Action>}
            </Section>
          </>
        )}
        {page === 'telemetry' && (
          <>
            {searchBox}
            <Section title="Activity">
              <SegmentedControl
                aria-label="Activity type"
                value={scope}
                onChange={filter}
                options={[
                  { label: 'All', value: 'all' },
                  { label: 'Decisions', value: 'decisions' },
                  { label: 'Waiting', value: 'waiting' },
                ]}
              />
              {events(
                d.items.filter(
                  (x) =>
                    match([x.title, x.source, x.subject, x.state].join(' ')) &&
                    (scope === 'all' ||
                      (scope === 'waiting' ? reviewable(x) : !!x.approval)),
                ),
              )}
              {!example && (
                <InlineLink href={'/dashboard/activity?org=' + org}>
                  Workspace activity
                </InlineLink>
              )}
            </Section>
            {runtime && (
              <Section title="Agent runs">
                {history(
                  runs.filter((r) => match(runName(r) + ' ' + r.turn.state)),
                )}
              </Section>
            )}
            {d.audit && (
              <Section title="Audit log">
                {d.audit.partial && <Text>Showing recent audit records.</Text>}
                <DataTable
                  title="Workspace audit"
                  editable={false}
                  columns={[
                    { key: 'time', label: 'Time' },
                    { key: 'action', label: 'Action' },
                    { key: 'outcome', label: 'Outcome', type: 'tag' },
                  ]}
                  rows={d.audit.rows
                    .filter((x) => match(x.action + ' ' + x.outcome))
                    .map((x) => ({ ...x, time: date(x.at, true) }))}
                />
                {!example && (
                  <InlineLink href={base + '/audit'}>Full audit log</InlineLink>
                )}
              </Section>
            )}
          </>
        )}
        {page === 'evaluations' && (
          <>
            {d.evaluations?.partial && (
              <Text role="status">Some evaluations are unavailable.</Text>
            )}
            {d.evaluations?.entries.length ? (
              <Section
                title="Evaluations"
                description={'Last ' + d.evaluations.days + ' days'}
              >
                <ListGroup>
                  {d.evaluations.entries.map((x) => (
                    <ListGroup.Item key={x.id}>
                      <Prose>
                        <Text>{x.name ?? x.id}</Text>
                        <Text>
                          {x.passed} passed · {x.failed} failed
                        </Text>
                        <Button
                          variant="secondary"
                          onClick={() =>
                            show({ panel: 'evaluation', id: x.id })
                          }
                        >
                          View evidence
                        </Button>
                      </Prose>
                    </ListGroup.Item>
                  ))}
                </ListGroup>
              </Section>
            ) : (
              <EmptyState title="No evaluations available" />
            )}
            {d.hasPoggle && (
              <InlineLink href={'/dashboard/products/poggle?org=' + org}>
                Open Poggle
              </InlineLink>
            )}
          </>
        )}
        {page === 'access' && (
          <>
            {d.registry?.partial && (
              <Text role="status">Some registry entries are unavailable.</Text>
            )}
            {d.registry?.entries.length ? (
              <Section title="Agent registry">
                {searchBox}
                <ListGroup>
                  {d.registry.entries
                    .filter((x) => match(x.name))
                    .map((x) => (
                      <ListGroup.Item key={x.id}>
                        <Prose>
                          {avatar(x)}
                          <Text>{x.name}</Text>
                          <Text>
                            {x.status} · {x.unresolved} unresolved
                          </Text>
                          <Button
                            variant="secondary"
                            onClick={() =>
                              show({ panel: 'principal', id: x.id })
                            }
                          >
                            View permissions
                          </Button>
                        </Prose>
                      </ListGroup.Item>
                    ))}
                </ListGroup>
              </Section>
            ) : (
              <EmptyState title="No registry entries available" />
            )}
            {d.sources.approvals && (
              <Section title="Approvals">
                {events(pending)}
                <InlineLink href={decisionLink}>Open approvals</InlineLink>
              </Section>
            )}
            {d.manager && d.usage && !example && (
              <Action href={base + '/autonomy'}>Autonomy report</Action>
            )}
            {!example && <InlineLink href={base}>People and teams</InlineLink>}
          </>
        )}
        {page === 'integrations' && (
          <>
            <Section title="Installed products">
              {d.installations?.length ? (
                <ListGroup>
                  {d.installations.map((p) => (
                    <ListGroup.Item key={p.appId}>
                      <Prose>
                        <Text>{p.name}</Text>
                        <Text color="supporting">
                          {p.scopes.length
                            ? p.scopes.join(', ')
                            : 'No granted scopes'}
                        </Text>
                        {!!p.subscribes?.length && (
                          <Text>Events · {p.subscribes.join(', ')}</Text>
                        )}
                        {!example && (
                          <InlineLink
                            href={
                              '/dashboard/products/' +
                              encodeURIComponent(p.appId) +
                              '?org=' +
                              org
                            }
                          >
                            Review product access
                          </InlineLink>
                        )}
                      </Prose>
                    </ListGroup.Item>
                  ))}
                </ListGroup>
              ) : (
                <EmptyState title="No installations to show" />
              )}
              {!example && <Action href={productPage}>Browse products</Action>}
            </Section>
            {d.sources.composio && <Integrations reload={refresh} />}
            {d.sources.connections && !example && (
              <InlineLink href={base + '/connections'}>
                Manage connections
              </InlineLink>
            )}
          </>
        )}
        {page === 'usage' && (
          <>
            {d.billing ? (
              <Section
                title="Billing"
                description={'Last ' + d.billing.days + ' days'}
              >
                <Text>
                  {money(d.billing.spent)} spent · {money(d.billing.available)}{' '}
                  available
                </Text>
                {!!d.billing.breakdown.length && (
                  <DataTable
                    title="Spend"
                    editable={false}
                    columns={[
                      { key: 'name', label: 'Service', type: 'title' },
                      {
                        key: 'micros',
                        label: 'Cost',
                        type: 'number',
                        format: money,
                      },
                    ]}
                    rows={d.billing.breakdown.map((item, i) => ({
                      id: String(i),
                      ...item,
                    }))}
                  />
                )}
                {!example && (
                  <Action href={base + '/wallet'}>Billing details</Action>
                )}
              </Section>
            ) : (
              <EmptyState title="Billing unavailable" />
            )}
            {d.usage && (
              <Section
                title="Usage"
                description={'Last ' + d.usage.days + ' days'}
              >
                <Text>
                  {format(d.usage.calls)} calls · {format(d.usage.changes)}{' '}
                  changes · {format(d.usage.denied)} denied
                </Text>
                <Text>
                  {d.usage.approvals.answered} answered ·{' '}
                  {d.usage.approvals.lapsed} expired
                </Text>
                {d.usage.approvals.median && (
                  <Text>Median response · {d.usage.approvals.median}</Text>
                )}
                {d.usage.agents.length > 0 && (
                  <DataTable
                    title="By agent"
                    editable={false}
                    columns={[
                      { key: 'name', label: 'Agent', type: 'title' },
                      ...['calls', 'records', 'sends', 'deletes'].map(
                        (key) => ({
                          key,
                          label: titleCase(key),
                          type: 'number' as const,
                        }),
                      ),
                    ]}
                    rows={d.usage.agents.map((item) => ({
                      ...item,
                      id: item.agentId,
                      name:
                        d.agents.find((a) => a.id === item.agentId)?.name ??
                        item.agentId,
                    }))}
                  />
                )}
              </Section>
            )}
          </>
        )}
      </Standalone>
      <Dialog
        open={!!view && view.panel !== 'stop'}
        onOpenChange={(v) => {
          if (!v && !busy) show()
        }}
        title={
          view?.panel === 'new'
            ? 'New agent'
            : view?.panel === 'edit'
              ? 'Edit agent'
              : view?.panel === 'summon'
                ? 'Run agent'
                : view?.panel === 'skills'
                  ? 'Skill proposals'
                  : (a?.name ??
                    ev?.title ??
                    principal?.name ??
                    assessment?.name ??
                    (run ? runName(run) : 'Details'))
        }
      >
        <Prose>
          {err && (
            <Text role="alert" color="error">
              {err}
            </Text>
          )}
          {notice && <Text role="status">{notice}</Text>}
          {(view?.panel === 'new' || (view?.panel === 'edit' && a)) && (
            <Editor
              key={a?.id ?? 'new'}
              cloud={d}
              agent={a}
              busy={busy}
              save={command}
            />
          )}
          {view?.panel === 'details' && a && (
            <>
              <Badge>{status(a, d.asOf)}</Badge>
              <Text>
                {a.model.model} · {titleCase(a.autonomy)}
              </Text>
              {a.instructions && <Text>{a.instructions}</Text>}
              {a.asking && (
                <Text>
                  {a.asking.question} · {date(a.asking.expiresAt, true)}
                </Text>
              )}
              <Text>
                {a.wakes.length
                  ? a.wakes.map((w) => triggerName(w, all)).join(' · ')
                  : 'On demand'}
              </Text>
              {a.memory && (
                <Section title="Memory">
                  <Text>{a.memory}</Text>
                </Section>
              )}
              <Text>
                {a.usage.turnsToday} runs · {money(a.usage.microsToday)} of{' '}
                {money(a.budget.microsPerDay)} daily limit
              </Text>
              {a.tools.length > 0 && <Text>Tools · {a.tools.join(', ')}</Text>}
              {a.instructions !== undefined && a.state !== 'stopped' && (
                <>
                  <Button
                    disabled={busy}
                    onClick={() => show({ panel: 'edit', id: a.id })}
                  >
                    Edit agent
                  </Button>
                  {a.state === 'active' && (
                    <Button
                      disabled={busy}
                      onClick={() => show({ panel: 'summon', id: a.id })}
                    >
                      Run now
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      move(
                        a,
                        a.state === 'active'
                          ? 'pause'
                          : a.state === 'draft'
                            ? 'activate'
                            : 'resume',
                      )
                    }
                  >
                    {buttonLabel(a)}
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={busy}
                    onClick={() => show({ panel: 'stop', id: a.id })}
                  >
                    Stop agent
                  </Button>
                </>
              )}
              {!!a.proposals && (
                <Button
                  variant="secondary"
                  onClick={() => show({ panel: 'skills', id: a.id })}
                >
                  Review skill proposals ({a.proposals})
                </Button>
              )}
              {a.skills?.map((skill) => (
                <Section
                  key={skill.name}
                  title={skill.name}
                  description={skill.description}
                >
                  {skill.body && <Text>{skill.body}</Text>}
                </Section>
              ))}
              <Section title="Runs">
                {history(runs.filter((r) => r.agent === a.id))}
              </Section>
            </>
          )}
          {view?.panel === 'summon' && a && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void command({
                  op: 'summon',
                  id: a.id,
                  note: new FormData(e.currentTarget).get('note') || undefined,
                })
              }}
            >
              <Prose>
                <TextArea
                  name="note"
                  label="Note for this run"
                  maxLength={2000}
                  optional
                />
                <Button type="submit" disabled={busy}>
                  Run now
                </Button>
              </Prose>
            </form>
          )}
          {view?.panel === 'skills' && a && (
            <Skills a={a} busy={busy} command={command} />
          )}
          {view?.panel === 'run' && run && (
            <>
              <Text>
                {when(run.turn.startedAt)} · {titleCase(run.turn.state)} ·{' '}
                {seconds(elapsed(run))}
              </Text>
              <Text>
                {run.turn.steps} steps · {run.turn.toolCalls} tool calls ·{' '}
                {money(run.turn.micros)}
              </Text>
              {run.turn.note && <Text>{run.turn.note}</Text>}
              <TextField
                label="Trace"
                value={run.turn.traceId}
                readOnly
                copyable
              />
              {run.effects.length > 0 && (
                <ListGroup>
                  {run.effects.map((effect) => (
                    <ListGroup.Item key={effect.key}>
                      <Text>
                        {effect.tool} · {effect.state} · {when(effect.at)}
                      </Text>
                    </ListGroup.Item>
                  ))}
                </ListGroup>
              )}
              <Button variant="secondary" onClick={() => inspect(run.agent)}>
                View agent
              </Button>
            </>
          )}
          {view?.panel === 'event' && ev && (
            <>
              <Text>
                {date(ev.at, true)} · {ev.source}
              </Text>
              <Badge>{ev.state}</Badge>
              <Text>{ev.subject}</Text>
              {ev.reason && <Text>{ev.reason}</Text>}
              {ev.actor && <Text>{ev.actor}</Text>}
              {ev.expires && <Text>Expires {date(ev.expires, true)}</Text>}
              {ev.trace && (
                <TextField label="Trace" value={ev.trace} readOnly copyable />
              )}
              {ev.approval && reviewable(ev) && !example && <Vote x={ev} />}
              {ev.href && ev.href.startsWith(base + '/') && !example && (
                <InlineLink href={ev.href}>Open original record</InlineLink>
              )}
              {rowAgent(ev) && (
                <Button
                  variant="secondary"
                  onClick={() => inspect(rowAgent(ev)!.id)}
                >
                  View agent
                </Button>
              )}
              {relatedRun(ev, runs, all) && (
                <Button
                  variant="secondary"
                  onClick={() =>
                    show({
                      panel: 'run',
                      id: relatedRun(ev, runs, all)!.turn.id,
                    })
                  }
                >
                  Related run
                </Button>
              )}
            </>
          )}
          {view?.panel === 'evaluation' && assessment && (
            <>
              <Text>
                {date(assessment.window.from)} – {date(assessment.window.to)}
              </Text>
              <Text>
                {assessment.passed} passed · {assessment.failed} failed
              </Text>
              {assessment.truncated && <Text>Partial results</Text>}
              {assessment.suites.map((s) => (
                <Text key={s.suite}>
                  {s.suite} · {s.passed} passed · {s.failed} failed
                </Text>
              ))}
              <Text>
                {assessment.claims.made} claims · {assessment.claims.open} open
              </Text>
              {assessment.evidence && (
                <Text>
                  {assessment.evidence.state} · {assessment.evidence.graded}{' '}
                  graded
                </Text>
              )}
              {assessment.evidence?.capabilities.map((c) => (
                <Text key={c.name}>
                  {c.name} · {c.graded} graded · {c.open} open
                </Text>
              ))}
            </>
          )}
          {view?.panel === 'principal' && principal && (
            <>
              <Text>
                {principal.health} · {principal.governance}
              </Text>
              {principal.lastActiveAt && (
                <Text>Last active {date(principal.lastActiveAt, true)}</Text>
              )}
              {principal.records.map((record) => (
                <Section
                  key={record.urn}
                  title={record.app}
                  description={record.source}
                >
                  <Text>
                    {record.status} · {record.health} · {record.governance}
                  </Text>
                  <TextField
                    label="Record"
                    value={record.urn}
                    readOnly
                    copyable
                  />
                </Section>
              ))}
            </>
          )}
        </Prose>
      </Dialog>
      <AlertDialog
        title="Stop agent?"
        open={view?.panel === 'stop'}
        danger
        confirmLabel="Stop agent"
        onOpenChange={(v) => {
          if (!v && !busy) show()
        }}
        onConfirm={async () => {
          if (a) await move(a, 'stop')
        }}
      >
        <Text>
          {a?.name} will stop permanently. You cannot resume this agent.
        </Text>
        {err && <Text role="alert">{err}</Text>}
      </AlertDialog>
    </Workspace>
  )
}

mount(document.getElementById('company')!, <App />)
