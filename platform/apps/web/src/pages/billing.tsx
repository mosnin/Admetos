import { Prose } from '@apollo/src/components/docs/Section'
import { Button as Control } from '@orbit/core/screens/button-clean'
import { ListGroup, Text } from '@orbit/core'
// Screen: an owner asks "what are my agents spending, and can they overspend?". Primary: add funds (Accounts).
// The balance and the period's spend come first, then who spent it, the limits nobody can pass, the cards
// agents may pay with, and the ledger as a table. Top-ups and cards are changed in the Accounts console.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import type { Wallet } from '../client/types'
import { Orb } from '../components/agent'
import {
  Receipt,
  CreditCard as CardIcon,
  Gauge,
  Wallet as WalletIcon,
} from '@orbit/core/icons'
import {
  type Column,
  DataTable,
  Facts,
  PageHead,
  RowMenu,
  SearchField,
  Section,
  StatTile,
  TableFoot,
  TickMeter,
  useListing,
} from '../components/data'
import { WorkspaceTrend } from '@apollo/src/components/chart-recipes/workspace'

import { Load } from '../components/load'
import { Badge, Empty, Segmented } from '../components/ui'
import { useResource } from '../lib/data'
import { money, now, stamp } from '../lib/format'
import { accountsUrl } from '../lib/links'
import { useShell } from '../shell'
import { EmptyNote } from '../components/page'
import { Sheet } from '../components/sheet'

type Entry = Wallet['ledger'][number]
type Budget = Wallet['budgets'][number]
const since = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
const per = (b: Budget) => (b.period === 'total' ? 'in total' : `a ${b.period}`)

/** The line under the title: what is left, what went out, and any limit that is used up. */
/** A wallet nobody has used: the empty state speaks, the header stays quiet. */
const unused = (w: Wallet) =>
  !w.ledger.length && !w.budgets.length && !w.balanceMicros

export function billingSummary(w: Wallet): string {
  const out = w.budgets.filter((b) => b.usedMicros >= b.limitMicros)
  return [
    `${money(w.balanceMicros)} left`,
    `${money(w.periodSpendMicros)} spent since ${since(w.periodStart)}`,
    out.length
      ? `${out.length} ${out.length === 1 ? 'budget is' : 'budgets are'} used up`
      : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function BillingPage() {
  const { viewer, setup } = useShell()
  const services = setup?.data?.services
  const wallet = useResource('wallet', (c) => c.wallet())
  const consoleHref =
    viewer && setup?.data && services?.wallet !== false
      ? accountsUrl(viewer.workspace, 'billing')
      : undefined
  const cardsHref =
    viewer && setup?.data && services?.cards !== false
      ? accountsUrl(viewer.workspace, 'cards')
      : undefined
  return (
    <Prose>
      <Prose>
        <PageHead
          title="Billing"
          sub={
            wallet.status === 'ready' && !unused(wallet.data)
              ? billingSummary(wallet.data)
              : ' '
          }
          actions={
            !consoleHref ||
            (wallet.status === 'ready' && unused(wallet.data)) ? null : (
              <Control asChild variant="primary">
                <a href={consoleHref}>Open wallet</a>
              </Control>
            )
          }
        />
        {cardsHref && (
          <Prose>
            <Control asChild variant="secondary">
              <a href={cardsHref}>
                <CardIcon size={16} />
                Manage cards and grants
              </a>
            </Control>
            <span>Review payment methods and agent spending permissions.</span>
          </Prose>
        )}
        <Load r={wallet} rows={8}>
          {(w) =>
            unused(w) ? (
              <Empty
                title="Nothing spent yet"
                action={
                  consoleHref && (
                    <Control asChild variant="primary">
                      <a href={consoleHref}>Open wallet</a>
                    </Control>
                  )
                }
              >
                {consoleHref
                  ? 'Review the balance and spending limits in your workspace wallet.'
                  : 'Your first transaction will appear here.'}
              </Empty>
            ) : (
              <>
                <Kpis w={w} />
                <Prose>
                  <ByAgent w={w} />
                  <Budgets w={w} href={consoleHref} />
                </Prose>

                <Ledger w={w} />
              </>
            )
          }
        </Load>
      </Prose>
    </Prose>
  )
}

function Kpis({ w }: { w: Wallet }) {
  const days = Math.max(1, (now() - Date.parse(w.periodStart)) / 86_400_000)
  const perDay = w.periodSpendMicros / days
  const lasts = perDay > 0 ? Math.floor(w.balanceMicros / perDay) : null
  const out = w.budgets.filter((b) => b.usedMicros >= b.limitMicros)
  const near = w.budgets.filter(
    (b) => b.usedMicros < b.limitMicros && b.usedMicros >= b.limitMicros * 0.8,
  )
  return (
    <Prose>
      <StatTile
        icon={WalletIcon}
        label="Balance"
        value={money(w.balanceMicros)}
        foot={
          lasts === null
            ? 'Nothing spent yet'
            : `About ${lasts} ${lasts === 1 ? 'day' : 'days'} at this rate`
        }
      />
      <StatTile
        icon={Receipt}
        label={`Spent since ${since(w.periodStart)}`}
        value={money(w.periodSpendMicros)}
        foot={`${money(perDay)} a day on average`}
      />
      <StatTile
        icon={Gauge}
        label="Budgets used up"
        value={w.budgets.length ? out.length + ' of ' + w.budgets.length : 0}
        foot={
          out.length
            ? out.map((b) => b.scope).join(', ')
            : near.length
              ? `${near.length} past 80%`
              : w.budgets.length
                ? 'All within limits'
                : 'None set'
        }
      />
    </Prose>
  )
}

function ByAgent({ w }: { w: Wallet }) {
  const ranked = [...w.byAgent].sort((a, b) => b.spendMicros - a.spendMicros)
  const total = ranked.reduce(
    (sum, row) => sum + Math.max(0, row.spendMicros),
    0,
  )
  return (
    <Section
      title="By agent"
      meta={`Since ${since(w.periodStart)} · ${ranked.length} ${ranked.length === 1 ? 'agent' : 'agents'}`}
    >
      {ranked.length ? (
        <>
          <WorkspaceTrend
            label="Spend by agent"
            labels={ranked.map((s) => s.agent.name)}
            variant="bar"
            series={[
              { label: 'Spend', values: ranked.map((s) => s.spendMicros) },
            ]}
            format={money}
          />
          <ListGroup>
            {ranked.map((s) => (
              <ListGroup.Item key={s.agent.id}>
                <Prose>
                  <Control asChild variant="ghost">
                    <Link to={`/agents/${encodeURIComponent(s.agent.id)}`}>
                      <Orb agent={{ id: s.agent.id }} size={24} />
                      <span>
                        <Text as="span" title={s.agent.name}>
                          {s.agent.name}
                        </Text>
                        <Text as="span" color="supporting">
                          {total > 0
                            ? Math.round((s.spendMicros * 100) / total) +
                              '% of agent spend'
                            : 'No spend'}
                        </Text>
                      </span>
                      <span>{money(s.spendMicros)}</span>
                    </Link>
                  </Control>
                </Prose>
              </ListGroup.Item>
            ))}
          </ListGroup>
        </>
      ) : (
        <EmptyNote>No agent has spent anything this period.</EmptyNote>
      )}
    </Section>
  )
}

function Budgets({ w, href }: { w: Wallet; href?: string }) {
  const sorted = [...w.budgets].sort(
    (a, b) => b.usedMicros / b.limitMicros - a.usedMicros / a.limitMicros,
  )
  return (
    <Section
      title="Budgets"
      meta="Current usage"
      actions={
        href && (
          <Control asChild variant="ghost">
            <a href={href}>Change</a>
          </Control>
        )
      }
    >
      {sorted.length ? (
        <ListGroup>
          {sorted.map((b) => {
            const share = b.usedMicros / b.limitMicros
            return (
              <ListGroup.Item key={b.id}>
                <Prose>
                  <span>
                    <Text as="span" title={b.scope}>
                      {b.scope}
                    </Text>
                    <Text as="span" color="supporting">
                      {money(b.usedMicros)} of {money(b.limitMicros)} {per(b)}
                    </Text>
                  </span>
                  <TickMeter
                    value={b.usedMicros}
                    max={b.limitMicros}
                    label={`${Math.round(share * 100)}% used`}
                  />
                  {share >= 1 ? (
                    <Badge tone="danger">Used up</Badge>
                  ) : (
                    <Text as="span" color="supporting">
                      {Math.round(share * 100)}%
                    </Text>
                  )}
                </Prose>
              </ListGroup.Item>
            )
          })}
        </ListGroup>
      ) : (
        <EmptyNote>
          No budgets. Set one so agents stop before they overspend.
        </EmptyNote>
      )}
    </Section>
  )
}

type Tab = 'all' | Entry['kind']
const TABS: Record<Tab, (e: Entry) => boolean> = {
  all: () => true,
  charge: (e) => e.kind === 'charge',
  topup: (e) => e.kind === 'topup',
  refund: (e) => e.kind === 'refund',
}
const TAB_LABEL: Record<Tab, string> = {
  all: 'All',
  charge: 'Charges',
  topup: 'Added',
  refund: 'Refunds',
}
const signed = (e: Entry) =>
  `${e.amountMicros < 0 ? '-' : '+'}${money(Math.abs(e.amountMicros))}`

function Ledger({ w }: { w: Wallet }) {
  const [open, setOpen] = useState<Entry | null>(null)
  const l = useListing(w.ledger, {
    tabs: TABS,
    initial: 'all' as Tab,
    text: (e) => e.memo,
    size: 12,
  })
  const net = useMemo(
    () => l.rows.reduce((n, e) => n + e.amountMicros, 0),
    [l.rows],
  )
  const columns: Column<Entry>[] = [
    {
      key: 'memo',
      header: 'Entry',

      cell: (e) => (
        <Control variant="ghost" type="button" onClick={() => setOpen(e)}>
          <Text as="span">{e.memo}</Text>
          <Text as="span" color="supporting">
            {e.kind === 'charge'
              ? 'Charge'
              : e.kind === 'topup'
                ? 'Added'
                : 'Refund'}
          </Text>
        </Control>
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
    { key: 'amount', header: 'Amount', cell: (e) => <span>{signed(e)}</span> },
    {
      key: 'menu',
      header: 'Actions',

      cell: (e) => (
        <RowMenu
          label={`Actions for ${e.memo}`}
          items={[
            { label: 'Details', onSelect: () => setOpen(e) },
            {
              label: 'Copy entry id',
              onSelect: () => void navigator.clipboard?.writeText(e.id),
            },
          ]}
        />
      ),
    },
  ]
  return (
    <Section
      title="Ledger"
      meta={`Newest first · showing ${l.shown.length} of ${l.rows.length}`}
    >
      <Prose>
        <Segmented
          label="Ledger by kind"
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
            label="Search the ledger"
            value={l.q}
            onChange={l.setQ}
          />
        </Prose>
      </Prose>
      {l.shown.length ? (
        <DataTable
          label="Ledger"
          columns={columns}
          rows={l.shown}
          rowKey={(e) => e.id}
        />
      ) : (
        <EmptyNote>
          {l.q
            ? `Nothing in the ledger matches “${l.q}”.`
            : 'Nothing charged yet.'}
        </EmptyNote>
      )}
      <TableFoot
        shown={l.shown.length}
        total={l.rows.length}
        note={`${net < 0 ? '-' : '+'}${money(Math.abs(net))} across these`}
        page={l.page}
        pages={l.pages}
        onPage={l.setPage}
      />
      <Sheet
        open={open !== null}
        onClose={() => setOpen(null)}
        title={
          open
            ? open.kind === 'charge'
              ? 'Charge'
              : open.kind === 'topup'
                ? 'Funds added'
                : 'Refund'
            : 'Entry'
        }
      >
        {open ? (
          <>
            <Text as="p">{open.memo}</Text>
            <Facts
              rows={[
                ['Amount', <span key="a">{signed(open)}</span>],
                ['When', stamp(open.at)],
                ['Id', <code key="i">{open.id}</code>],
              ]}
            />
          </>
        ) : null}
      </Sheet>
    </Section>
  )
}
