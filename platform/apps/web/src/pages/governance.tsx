import { Prose } from '@apollo/src/components/docs/Section'
import { Button as Control } from '@orbit/core/screens/button-clean'
import { Text } from '@orbit/core'
// Screen: an owner or admin asks "what did my agents ask, and what may they do without asking?". Primary:
// answer a held call. Four views, one route each: the asks (waiting and decided), standing mandates, the
// rules, and the audit trail. The full queue and the audit export live in the Accounts console.
import { useMemo, useState } from 'react'

import type { Agent, Approval, AuditEntry } from '../client/types'
import { Orb } from '../components/agent'

import {
  Bot,
  CircleCheck as CheckCircle,
  CircleError as ErrorCircle,
  Globe,
  CircleSubtract as Stopped,
} from '@orbit/core/icons'
import {
  type Column,
  DataTable,
  Facts,
  PageHead,
  RowMenu,
  SearchField,
  Section,
  TableFoot,
  useListing,
} from '../components/data'

import { Load } from '../components/load'
import { Avatar, Badge, Empty, Segmented } from '../components/ui'
import { useClient, useResource } from '../lib/data'
import { money, now, stamp } from '../lib/format'
import { accountsUrl } from '../lib/links'
import { useShell } from '../shell'
import { EmptyNote } from '../components/page'
import { Sheet } from '../components/sheet'

export function decidedWord(a: Pick<Approval, 'status'>): string {
  return {
    pending: 'Waiting',
    approved: 'Approved',
    denied: 'Denied',
    expired: 'Expired',
    executed: 'Ran',
    failed: 'Failed',
    refused: 'Refused',
  }[a.status]
}

/** The line under the title: what waits, what is at stake, what runs out soon. */
export function approvalsSummary(waiting: Approval[]): string {
  if (!waiting.length) return 'Nothing waits on you'
  const mine = waiting.filter((a) => a.mayVote).length
  const stake = waiting.reduce((n, a) => n + (a.costMicros ?? 0), 0)
  const soon = waiting.filter(
    (a) => Date.parse(a.expiresAt) - now() < 60 * 60_000,
  ).length
  return [
    `${waiting.length} held ${waiting.length === 1 ? 'call' : 'calls'}${mine ? `, ${mine} ${mine === 1 ? 'waits' : 'wait'} on you` : ''}`,
    stake ? `up to ${money(stake)} at stake` : null,
    soon
      ? `${soon} ${soon === 1 ? 'expires' : 'expire'} within the hour`
      : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function GovernancePage() {
  const { viewer } = useShell()
  return (
    <Prose>
      <Prose>
        <PageHead
          title="Audit log"
          sub={viewer?.workspace.name ?? ''}
          actions={
            viewer && (
              <Control asChild variant="secondary">
                <a href={accountsUrl(viewer.workspace, 'audit')}>
                  Full log in Accounts
                </a>
              </Control>
            )
          }
        />
        <Audit />
      </Prose>
    </Prose>
  )
}

type AuditTab = 'all' | 'refused' | 'people' | 'agents'
const AUDIT_TABS: Record<AuditTab, (e: AuditEntry) => boolean> = {
  all: () => true,
  refused: (e) => !e.ok,
  people: (e) => e.actor.kind === 'user',
  agents: (e) => e.actor.kind === 'agent',
}
const AUDIT_LABEL: Record<AuditTab, string> = {
  all: 'All',
  refused: 'Refused',
  people: 'People',
  agents: 'Agents',
}
const ACTION: Record<string, string> = {
  'call.held': 'asked before a call',
  'call.allowed': 'made an allowed call',
  'call.executed': 'ran an approved call',
  'call.denied': 'was denied a call',
  'call.refused': 'refused a call',
  'workspace.setup': 'set up this workspace',
  'agent.updated': 'updated an agent',
  'agent.created': 'registered an agent',
  'installation.created': 'connected a product',
  'call.failed': 'had a call fail',
  'connection.connected': 'connected a tool',
  'connection.failed': 'lost a connection',
  'mandate.granted': 'granted a mandate',
  'mandate.revoked': 'revoked a mandate',
  'budget.changed': 'changed a budget',
  'budget.exceeded': 'recorded a budget overrun',
  'agent.paused': 'paused an agent',
  'member.invited': 'invited someone',
  sign_in: 'signed in',
}
const actorOf = (e: AuditEntry) =>
  e.actor.name ??
  (e.actor.kind === 'system'
    ? 'Admetos'
    : e.actor.kind === 'anonymous'
      ? 'Someone signed out'
      : e.actor.kind)

function Audit() {
  const client = useClient()
  const r = useResource('audit', (c) => c.audit())
  const [more, setMore] = useState<{
    items: AuditEntry[]
    next: string | null
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<AuditEntry | null>(null)
  const byName = useMemo(() => new Map<string, Agent>(), [])
  const items = useMemo(
    () => [...(r.data?.items ?? []), ...(more?.items ?? [])],
    [r.data, more],
  )
  const next = more ? more.next : (r.data?.next ?? null)
  const l = useListing(items, {
    tabs: AUDIT_TABS,
    initial: 'all' as AuditTab,
    text: (e) =>
      `${actorOf(e)} ${e.action} ${ACTION[e.action] ?? ''} ${e.target ?? ''}`,
    size: 15,
  })
  const older = async () => {
    if (!next) return
    setBusy(true)
    setFailed(false)
    try {
      const page = await client.audit(next)
      setMore((m) => ({
        items: [...(m?.items ?? []), ...page.items],
        next: page.next,
      }))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const columns: Column<AuditEntry>[] = [
    {
      key: 'what',
      header: 'What happened',

      cell: (e) => (
        <Control variant="ghost" type="button" onClick={() => setOpen(e)}>
          <ActorMark e={e} byName={byName} />
          {actorOf(e)} {ACTION[e.action] ?? e.action}
        </Control>
      ),
    },
    {
      key: 'target',
      header: 'On',
      cell: (e) =>
        e.target ? (
          <Text as="span" color="supporting">
            {e.target}
          </Text>
        ) : (
          <Text as="span" color="supporting">
            —
          </Text>
        ),
    },
    {
      key: 'result',
      header: 'Result',
      cell: (e) =>
        e.ok ? (
          <Badge tone="muted" icon={CheckCircle}>
            Done
          </Badge>
        ) : (
          <Badge tone="danger" icon={ErrorCircle}>
            Refused
          </Badge>
        ),
    },
    {
      key: 'when',
      header: 'When',
      cell: (e) => (
        <Text as="span" color="supporting">
          {stamp(e.at)}
        </Text>
      ),
    },
    {
      key: 'menu',
      header: 'Actions',

      cell: (e) => (
        <RowMenu
          label={`Actions for entry ${e.seq}`}
          items={[
            { label: 'Details', onSelect: () => setOpen(e) },
            ...(e.traceId
              ? [
                  {
                    label: 'Copy trace id',
                    onSelect: () =>
                      void navigator.clipboard?.writeText(e.traceId!),
                  },
                ]
              : []),
            ...(e.target
              ? [
                  {
                    label: 'Copy target',
                    onSelect: () =>
                      void navigator.clipboard?.writeText(e.target!),
                  },
                ]
              : []),
          ]}
        />
      ),
    },
  ]
  return (
    <Load r={r} rows={8}>
      {(page) =>
        page.items.length ? (
          <Section
            title="Recent events"
            meta="Written as they happen and never edited"
          >
            <Prose>
              <Segmented
                label="Events by kind"
                value={l.tab}
                onChange={l.setTab}
                options={(Object.keys(AUDIT_TABS) as AuditTab[]).map((t) => ({
                  value: t,
                  label: AUDIT_LABEL[t],
                  count: l.count(t),
                }))}
              />
              <Prose>
                <SearchField
                  label="Search the log"
                  value={l.q}
                  onChange={l.setQ}
                />
              </Prose>
            </Prose>
            {l.shown.length ? (
              <DataTable
                label="Audit log"
                columns={columns}
                rows={l.shown}
                rowKey={(e) => String(e.seq)}
              />
            ) : (
              <EmptyNote>
                {l.q
                  ? `Nothing in the log matches “${l.q}”.`
                  : `No ${AUDIT_LABEL[l.tab].toLowerCase()} events loaded.`}
              </EmptyNote>
            )}
            <TableFoot
              shown={l.shown.length}
              total={l.rows.length}
              note={
                next ? (
                  <Control
                    variant="ghost"
                    type="button"
                    disabled={busy}
                    onClick={() => void older()}
                  >
                    {failed
                      ? 'Older events did not load, try again'
                      : busy
                        ? 'Loading older events'
                        : 'Load older events'}
                  </Control>
                ) : (
                  'the whole log is loaded'
                )
              }
              page={l.page}
              pages={l.pages}
              onPage={l.setPage}
            />
            <Sheet
              open={open !== null}
              onClose={() => setOpen(null)}
              title={open ? `Event ${open.seq}` : 'Event'}
            >
              {open ? (
                <>
                  <Text as="p">
                    {actorOf(open)} {ACTION[open.action] ?? open.action}.
                  </Text>
                  <Facts
                    rows={[
                      ['Result', open.ok ? 'Done' : 'Refused'],
                      ['When', stamp(open.at)],
                      ['Who', `${actorOf(open)} (${open.actor.kind})`],
                      ['Action', <code key="a">{open.action}</code>],
                      [
                        'On',
                        open.target ? (
                          <code key="t">{open.target}</code>
                        ) : (
                          'Nothing'
                        ),
                      ],
                      [
                        'Trace',
                        open.traceId ? (
                          <code key="r">{open.traceId}</code>
                        ) : (
                          'None recorded'
                        ),
                      ],
                      ['Sequence', <span key="s">{open.seq}</span>],
                    ]}
                  />
                </>
              ) : null}
            </Sheet>
          </Section>
        ) : (
          <Empty title="Nothing recorded yet">
            Every sign-in, grant and agent action is written here and cannot be
            edited.
          </Empty>
        )
      }
    </Load>
  )
}

function ActorMark({
  e,
  byName,
}: {
  e: AuditEntry
  byName: Map<string, Agent>
}) {
  if (e.actor.kind === 'user' && e.actor.name)
    return <Avatar actor={{ type: 'user', name: e.actor.name }} size={24} />
  const agent =
    e.actor.kind === 'agent' && e.actor.name
      ? byName.get(e.actor.name)
      : undefined
  if (agent) return <Orb agent={agent} size={24} />
  if (e.actor.kind === 'agent')
    return (
      <span>
        <Bot size={14} />
      </span>
    )
  if (e.actor.kind === 'anonymous')
    return (
      <span>
        <Stopped size={14} />
      </span>
    )
  return (
    <span>
      <Globe size={14} />
    </span>
  )
}
