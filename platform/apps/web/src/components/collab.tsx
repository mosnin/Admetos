import { Text, ListGroup } from '@orbit/core'
import { Button as Control } from '@orbit/core/screens/button-clean'
import { Prose } from '@apollo/src/components/docs/Section'
// People and agents on one record, as equals: who else is looking (an avatar stack in the view header), the
// discussion (threads, mentions, reactions, resolve), and the inbox behind the header bell. Every piece draws
// nothing when collab is not configured. Agents are drawn through Orb; a person's presence is the one dot.
import { Suspense, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import type { Notice, Subject, Who } from '../client/collab'
import { chunk } from '../lib/chunk'
import { useCollab, useInbox, useMentionable, usePeers } from '../lib/collab'
import { short } from '../lib/format'
import { Orb } from './agent'
import { Bell } from '@orbit/core/icons'
import { Avatar, Button } from './ui'
import { Sheet } from './sheet'

/** Who is drawn for a principal: an orb for an agent, initials and the presence dot for a person. */
export function Face({
  who,
  size = 24,
  online,
}: {
  who: Pick<Who, 'id' | 'kind' | 'name'>
  size?: 16 | 20 | 24 | 32
  online?: boolean
}) {
  return who.kind === 'agent' ? (
    <Orb
      agent={{ id: who.id, state: 'working' }}
      size={size}
      label={who.name}
    />
  ) : (
    <Avatar
      actor={{ type: 'user', name: who.name }}
      size={size}
      online={online}
    />
  )
}

/** Everyone else on this record right now. Absent when nobody is. */
export function PresenceStack({
  subject,
  max = 4,
}: {
  subject: Subject | null
  max?: number
}) {
  const peers = usePeers(subject)
  if (!peers.length) return null
  const shown = peers.slice(0, max)
  const rest = peers.length - shown.length
  const label =
    peers.length === 1
      ? `${peers[0]!.name} is here`
      : `${peers.length} others here: ${peers.map((p) => p.name).join(', ')}`
  return (
    <span
      role="group"
      aria-label={label}
      title={peers.map((p) => p.name).join(', ')}
    >
      {shown.map((p) => (
        <span key={p.id}>
          <Face
            who={p}
            size={24}
            online={p.kind === 'person' ? true : undefined}
          />
        </span>
      ))}
      {rest > 0 ? <span>+{rest}</span> : null}
    </span>
  )
}

const DiscussionBody = chunk<
  typeof import('./discussion'),
  'Discussion',
  { subject: Subject }
>(() => import('./discussion'), 'Discussion')

/** A record's discussion: open threads, then resolved ones folded, then the composer. Absent without collab. */
export const Discussion = Object.assign(
  function Discussion({ subject }: { subject: Subject | null }) {
    const port = useCollab()
    if (!port || !subject) return null
    return (
      <Suspense
        fallback={
          <section aria-label="Discussion">
            <Text as="h3" variant="heading-xs">
              Discussion
            </Text>
          </section>
        }
      >
        <DiscussionBody subject={subject} />
      </Suspense>
    )
  },
  { preload: DiscussionBody.preload },
)

const NOTICE_VERB: Record<Notice['kind'], string> = {
  mention: 'mentioned you',
  reply: 'replied',
  approval: 'needs your approval',
  other: 'sent you something',
}

/** How a request that no longer asks anything ended. */
const SETTLED: Record<string, string> = {
  approved: 'Approved',
  denied: 'Denied',
  expired: 'Expired',
  withdrawn: 'Withdrawn',
}

/** The header bell: a count of what is unread or waiting, and the inbox behind it. Absent without collab. */
export function InboxBell() {
  const port = useCollab()
  if (!port) return null
  return <Bellwether />
}

function Bellwether() {
  const port = useCollab()!
  const [open, setOpen] = useState(false)
  const { items, count } = useInbox(open)
  const everyone = useMentionable()
  const names = useMemo(
    () => new Map(everyone.map((w) => [w.id, w])),
    [everyone],
  )
  const navigate = useNavigate()
  const go = (n: Notice) => {
    setOpen(false)
    if (n.unread && !n.id.startsWith('ask:')) void port.markRead(n.id)
    const s = n.subject
    if (!s) return
    if (s.kind === 'approval')
      navigate(`/governance?approval=${encodeURIComponent(s.id)}`)
    else if (s.kind === 'work')
      navigate(`/work?work=${encodeURIComponent(s.id)}`)
    else if (s.kind === 'file')
      navigate(
        `/drive?item=${encodeURIComponent(`urn:admetos:drive:file:${s.id}`)}`,
      )
    else navigate(`?agent=${encodeURIComponent(s.id)}`)
  }
  return (
    <>
      <Control
        variant="ghost"
        type="button"
        onClick={() => setOpen(true)}
        aria-label={count ? `Inbox, ${count} new` : 'Inbox'}
        title="Inbox"
      >
        <Bell size={16} />
        {count ? <span>{count}</span> : null}
      </Control>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Inbox"
        aside={
          items.some((n) => n.unread && !n.id.startsWith('ask:')) ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void port.markRead('all')}
            >
              Mark all read
            </Button>
          ) : null
        }
      >
        {items.length ? (
          <ListGroup>
            {items.map((n) => {
              const by = n.by
                ? (names.get(n.by.id) ??
                  (n.by.name
                    ? {
                        id: n.by.id,
                        kind: n.by.id.startsWith('agt_')
                          ? ('agent' as const)
                          : ('person' as const),
                        name: n.by.name,
                      }
                    : null))
                : null
              return (
                <ListGroup.Item key={n.id}>
                  <Prose>
                    <Control
                      variant="ghost"
                      type="button"
                      onClick={() => go(n)}
                      data-unread={n.unread ? '' : undefined}
                    >
                      {by ? (
                        <Face who={by} size={24} />
                      ) : (
                        <Text as="span" color="supporting">
                          <Bell size={14} />
                        </Text>
                      )}
                      <span>
                        <span>
                          {by ? by.name : 'Admetos'}{' '}
                          {n.settled
                            ? 'asked for your approval'
                            : NOTICE_VERB[n.kind]}
                        </span>
                        {n.subject?.title ? (
                          <Text as="span" color="supporting">
                            {n.subject.title}
                          </Text>
                        ) : null}
                      </span>
                      {n.settled ? (
                        <Text as="span" color="supporting">
                          {SETTLED[n.settled] ?? 'Closed'}
                        </Text>
                      ) : null}
                      <time dateTime={n.at}>{short(n.at)}</time>
                    </Control>
                  </Prose>
                </ListGroup.Item>
              )
            })}
          </ListGroup>
        ) : (
          <Text as="p">Nothing yet.</Text>
        )}
      </Sheet>
    </>
  )
}
