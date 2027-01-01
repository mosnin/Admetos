import { Prose } from '@apollo/src/components/docs/Section'
import { Button as Control } from '@orbit/core/screens/button-clean'
import { Text, ListGroup } from '@orbit/core'
import { useMemo, useState } from 'react'
import { workspacePage } from '../lib/dashboard'
import { useShell } from '../shell'
import { useSearchParams } from 'react-router'
import type { WorkFilter } from '../client/port'
import type { Agent, LiveWork, WorkItem } from '../client/types'
import { actorName, FeedRow } from '../components/feed'

import { PageHead, SearchField, Section } from '../components/data'

import { Load } from '../components/load'
import { Segmented } from '../components/ui'
import { useClient, useResource } from '../lib/data'
import { appName, now, sentence } from '../lib/format'
import { EmptyNote } from '../components/page'

export function dayOf(iso: string, at: number = now()): string {
  const d = new Date(iso)
  const today = new Date(at)
  const start = (x: Date) =>
    Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate())
  const days = Math.round((start(today) - start(d)) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

export function groupByDay(
  items: WorkItem[],
  at?: number,
): [string, WorkItem[]][] {
  const out = new Map<string, WorkItem[]>()
  for (const w of items) {
    const k = dayOf(w.time, at)
    out.set(k, [...(out.get(k) ?? []), w])
  }
  return [...out]
}

const WEEK = 7 * 86_400_000

/** The line under the title: how much work, where, and what of it needs the person. */
export function workSummary(list: LiveWork[]): string {
  if (!list.length) return 'Nothing yet'
  const apps = new Set(list.map((w) => w.app)).size
  const n = (s: LiveWork['state'][]) =>
    list.filter((w) => s.includes(w.state)).length
  const weekFailed = list.filter(
    (w) =>
      (w.state === 'failed' || w.state === 'canceled') &&
      Date.parse(w.updatedAt) >= now() - WEEK,
  ).length
  return [
    `${list.length} pieces of work in ${apps} ${apps === 1 ? 'product' : 'products'}`,
    n(['running', 'queued']) ? `${n(['running', 'queued'])} running` : null,
    n(['waiting']) ? `${n(['waiting'])} waiting on you` : null,
    weekFailed ? `${weekFailed} stopped this week` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function WorkPage() {
  const { viewer } = useShell()
  return (
    <Prose>
      <Prose>
        <PageHead
          title="Activity"
          sub="Events from connected products"
          actions={
            viewer && (
              <Control asChild variant="secondary">
                <a href={workspacePage(viewer.workspace.slug, 'activity')}>
                  Workspace activity
                </a>
              </Control>
            )
          }
        />
        <Activity />
      </Prose>
    </Prose>
  )
}

const FEEDS: { value: WorkFilter; label: string }[] = [
  { value: 'everything', label: 'Everything' },
  { value: 'agents', label: 'Agents' },
  { value: 'mine', label: 'Mine' },
]

/** Who did what across products, day by day, with more on request (the activity API pages by cursor). */
function Activity() {
  const client = useClient()
  const [filter, setFilter] = useState<WorkFilter>('everything')
  const [params] = useSearchParams()
  const query = params.get('q') ?? ''
  const [search, setSearch] = useState({ query, text: query })
  const q = search.query === query ? search.text : query
  const setQ = (text: string) => setSearch({ query, text })
  const first = useResource(`work:${filter}`, (c) => c.work(filter))
  const [more, setMore] = useState<{
    key: string
    items: WorkItem[]
    next: string | null
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const byName = useMemo(() => new Map<string, Agent>(), [])
  const loadMore = async (next: string) => {
    setBusy(true)
    setFailed(false)
    try {
      const page = await client.work(filter, next)
      setMore((m) => ({
        key: filter,
        items: [...(m?.key === filter ? m.items : []), ...page.items],
        next: page.next,
      }))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section title="Activity" meta="Connected products">
      <Prose>
        <Segmented
          label="Whose activity"
          value={filter}
          onChange={setFilter}
          options={FEEDS.filter((f) => f.value !== 'mine')}
        />
        <Prose>
          <SearchField label="Search activity" value={q} onChange={setQ} />
        </Prose>
      </Prose>
      <Load r={first} rows={6}>
        {(page) => {
          const extra = more?.key === filter ? more : null
          const items = [...page.items, ...(extra?.items ?? [])]
          const next = extra ? extra.next : page.next
          const needle = q.trim().toLowerCase()
          const shown = needle
            ? items.filter((w) =>
                `${actorName(w)} ${sentence(w.type)} ${w.title ?? ''} ${appName(w.app)}`
                  .toLowerCase()
                  .includes(needle),
              )
            : items
          return (
            <>
              {shown.length ? (
                <Prose>
                  {groupByDay(shown).map(([day, rows]) => (
                    <section key={day} aria-label={day}>
                      <Text as="h3" variant="heading-xs">
                        {day}
                      </Text>
                      <ListGroup>
                        {rows.map((w) => (
                          <FeedRow key={w.id} w={w} byName={byName} />
                        ))}
                      </ListGroup>
                    </section>
                  ))}
                </Prose>
              ) : (
                <EmptyNote>
                  {needle
                    ? `Nothing matches “${q}”.`
                    : filter === 'mine'
                      ? 'You have not changed anything yet.'
                      : 'No matching product activity has been reported.'}
                </EmptyNote>
              )}
              <Prose>
                <Text as="span" color="supporting">
                  {shown.length} {shown.length === 1 ? 'change' : 'changes'}
                  {failed ? ' · the next page did not load' : ''}
                </Text>
                {next ? (
                  <Control
                    variant="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => void loadMore(next)}
                  >
                    {failed ? 'Try again' : busy ? 'Loading' : 'Show older'}
                  </Control>
                ) : (
                  <Text as="span" color="supporting">
                    That is everything
                  </Text>
                )}
              </Prose>
            </>
          )
        }}
      </Load>
    </Section>
  )
}
