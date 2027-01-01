import { type ReactNode, useState } from 'react'
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from '@orbit/core/ui/table'
import { ListGroup, Pagination, Progress, Text } from '@orbit/core'
import {
  Prose,
  Section as ContentSection,
} from '@apollo/src/components/docs/Section'
import { StatCard } from '@orbit/core/screens/stat-card-clean'
import {
  DropdownMenu,
  type DropdownMenuItem,
  type DropdownMenuProps,
} from '@orbit/core/screens/dropdown-menu-clean'
import { IconButton } from '@orbit/core/screens/icon-button-clean'
import { TextField } from '@orbit/core/screens/text-field-clean'
import { Select } from '@orbit/core/screens/select-clean'
import type { LiveWork } from '../client/types'
import {
  CircleCheck as CheckCircle,
  Clock,
  CircleError as ErrorCircle,
  CirclePending as Hourglass,
  type OrbitIcon as Icon,
  DotsThree as More,
  Play,
  Search,
  CircleSubtract as Stopped,
} from '@orbit/core/icons'
import { PageHeader } from './page'
import { Badge, useCrumb } from './ui'

export function Section({
  title,
  meta,
  actions,
  children,
  id,
}: {
  title: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  children: ReactNode
  id?: string
}) {
  const section = (
    <ContentSection
      title={typeof title === 'string' ? title : undefined}
      description={meta}
    >
      {typeof title !== 'string' && title}
      {actions}
      {children}
    </ContentSection>
  )
  return id ? <div id={id}>{section}</div> : section
}
export function PageHead({
  title,
  sub,
  actions,
  crumb,
  back,
}: {
  title: ReactNode
  sub?: ReactNode
  actions?: ReactNode
  crumb?: string
  back?: ReactNode
}) {
  useCrumb(crumb ?? (typeof title === 'string' ? title : null))
  return (
    <PageHeader title={title} subtitle={sub} lead={back}>
      {actions}
    </PageHeader>
  )
}
export function StatTile({
  icon: Icon,
  label,
  value,
  meter,
  foot,
  href,
}: {
  icon: Icon
  label: string
  value: string | number
  meter?: ReactNode
  foot?: ReactNode
  href?: string
}) {
  return (
    <StatCard
      label={label}
      value={value}
      icon={<Icon />}
      chart={meter}
      footer={foot}
      href={href}
    />
  )
}
export function TickMeter({
  label,
  value,
  max,
}: {
  label: string
  value: number
  max: number
}) {
  return <Progress label={label} value={value} max={max} />
}

const STATE: Record<
  LiveWork['state'],
  {
    word: string
    icon: Icon
    tone: 'accent' | 'warning' | 'success' | 'danger' | 'neutral'
  }
> = {
  running: { word: 'Running', icon: Play, tone: 'accent' },
  waiting: { word: 'Waiting on you', icon: Hourglass, tone: 'warning' },
  queued: { word: 'Queued', icon: Clock, tone: 'neutral' },
  succeeded: { word: 'Done', icon: CheckCircle, tone: 'success' },
  failed: { word: 'Failed', icon: ErrorCircle, tone: 'danger' },
  canceled: { word: 'Canceled', icon: Stopped, tone: 'neutral' },
}
export const stateWord = (s: LiveWork['state']) => STATE[s].word

const BADGE_TONE = {
  accent: 'accent',
  warning: 'warn',
  success: 'live',
  danger: 'danger',
  neutral: 'muted',
} as const

/** A state as a word with a glyph on a tint: never colour alone, never a dot. */
export function StatusChip({ state }: { state: LiveWork['state'] }) {
  const s = STATE[state]
  return (
    <Badge tone={BADGE_TONE[s.tone]} icon={s.icon}>
      {s.word}
    </Badge>
  )
}

export function SearchField({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string
  onChange: (v: string) => void
  label: string
  placeholder?: string
}) {
  return (
    <TextField
      type="search"
      prefix={<Search />}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      placeholder={placeholder ?? label}
    />
  )
}

export interface MenuItem {
  label: string
  href?: string
  onSelect?: () => void
  danger?: boolean
  checked?: boolean
  /** The rarer actions behind one item ("More"): choosing it shows these in place of the menu. */
  items?: MenuItem[]
  /** Draw a rule above this item, to start a new group. */
  separator?: boolean
}

/**
 * Where a fixed element's coordinates start: the viewport, or the nearest ancestor that contains fixed elements.
 * The individual transform properties count too: `translate: 0px` makes a containing block just as `transform` does.
 */
export function frameOf(el: HTMLElement): { top: number; left: number } {
  for (let a = el.parentElement; a; a = a.parentElement) {
    const c = getComputedStyle(a)
    const moved = (v: string | undefined) => !!v && v !== 'none'
    if (
      c.transform !== 'none' ||
      moved(c.translate) ||
      moved(c.rotate) ||
      moved(c.scale) ||
      c.filter !== 'none' ||
      c.perspective !== 'none' ||
      c.backdropFilter !== 'none' ||
      /paint|layout|strict|content/.test(c.contain)
    ) {
      const r = a.getBoundingClientRect()
      return { top: r.top, left: r.left }
    }
  }
  return { top: 0, left: 0 }
}
function actions(items: MenuItem[]): DropdownMenuItem[] {
  return items.map(
    ({ label, href, onSelect, danger, checked, separator, items }) => ({
      label,
      danger,
      checked,
      divider: separator,
      submenu: items && actions(items),
      onSelect: href ? () => window.location.assign(href) : onSelect,
    }),
  )
}
export function Menu({
  trigger,
  items,
  label,
  align = 'end',
}: {
  trigger: DropdownMenuProps['trigger']
  items: MenuItem[]
  label: string
  align?: 'start' | 'end'
}) {
  return (
    <DropdownMenu
      trigger={trigger}
      items={actions(items)}
      aria-label={label}
      align={align}
    />
  )
}
export function RowMenu({
  items,
  label,
}: {
  items: MenuItem[]
  label: string
}) {
  if (!items.length) return null
  return (
    <Menu
      items={items}
      label={label}
      trigger={({ triggerProps }) => (
        <IconButton {...triggerProps} label={label} icon={<More />} />
      )}
    />
  )
}
export function Pager({
  page,
  pages,
  onPage,
}: {
  page: number
  pages: number
  onPage: (n: number) => void
}) {
  return pages > 1 ? (
    <Pagination page={page} totalPages={pages} onPageChange={onPage} />
  ) : null
}
export interface Column<T> {
  key: string
  header: ReactNode
  cell: (row: T) => ReactNode
}
export type RowProps = React.HTMLAttributes<HTMLTableRowElement> & {
  draggable?: boolean
} & { [data: `data-${string}`]: string | boolean | undefined }
export function DataTable<T extends object>({
  columns,
  rows,
  rowKey,
  label,
  rowProps,
}: {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  label: string
  rowProps?: (row: T) => RowProps
}) {
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <TableHead scope="col" key={column.key}>
              {column.header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={rowKey(row)} {...rowProps?.(row)}>
            {columns.map((column) => (
              <TableCell key={column.key}>{column.cell(row)}</TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

export function useListing<T, K extends string>(
  items: T[],
  opts: {
    tabs: Record<K, (x: T) => boolean>
    initial: K
    text: (x: T) => string
    size?: number
  },
) {
  const size = opts.size ?? 10
  const [tab, setTabRaw] = useState<K>(opts.initial)
  const [q, setQRaw] = useState('')
  const [page, setPage] = useState(1)
  const { text, tabs } = opts
  const needle = q.trim().toLowerCase()
  const matched = needle
    ? items.filter((x) => text(x).toLowerCase().includes(needle))
    : items
  const rows = matched.filter(tabs[tab])
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const at = Math.min(page, pages)
  return {
    tab,
    setTab: (t: K) => {
      setTabRaw(t)
      setPage(1)
    },
    q,
    setQ: (v: string) => {
      setQRaw(v)
      setPage(1)
    },
    count: (t: K) => matched.filter(tabs[t]).length,
    rows,
    shown: rows.slice((at - 1) * size, at * size),
    page: at,
    pages,
    setPage,
    reset: () => setPage(1),
  }
}
export function FilterMenu<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <Select
      aria-label={label}
      value={String(value)}
      options={options.map((o) => ({ label: o.label, value: String(o.value) }))}
      onChange={(next) => {
        const option = options.find((o) => String(o.value) === next)
        if (option) onChange(option.value)
      }}
    />
  )
}
export function TableFoot({
  shown,
  total,
  note,
  page,
  pages,
  onPage,
}: {
  shown: number
  total: number
  note?: ReactNode
  page: number
  pages: number
  onPage: (n: number) => void
}) {
  return (
    <Prose>
      <Text color="supporting">
        {shown} of {total}
      </Text>
      {note}
      <Pager page={page} pages={pages} onPage={onPage} />
    </Prose>
  )
}
export function Facts({ rows }: { rows: [label: string, value: ReactNode][] }) {
  return (
    <ListGroup>
      {rows.map(([label, value]) => (
        <ListGroup.Item key={label}>
          <Prose>
            <Text color="supporting">{label}</Text>
            {value}
          </Prose>
        </ListGroup.Item>
      ))}
    </ListGroup>
  )
}
