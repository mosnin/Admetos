import { InlineLink, ListGroup, Text } from '@orbit/core'
import { Prose } from '@apollo/src/components/docs/Section'
import { Avatar } from '@orbit/core/screens/avatar-clean'
import type { Agent, WorkItem } from '../client/types'
import { appName, sentence, short } from '../lib/format'
import { destinationFor } from '../lib/links'
export const actorName = (w: WorkItem) =>
  w.actor.name ?? (w.actor.kind === 'system' ? appName(w.app) : 'Someone')

export function FeedRow({
  w,
  byName,
}: {
  w: WorkItem
  byName: Map<string, Agent>
}) {
  const who = actorName(w)
  const agent = w.actor.kind === 'agent' ? byName.get(who) : undefined
  const dest = w.subject ? destinationFor(w.subject) : null
  const href =
    dest?.kind === 'app'
      ? import.meta.env.BASE_URL.replace(/\/$/, '') + dest.path
      : dest?.kind === 'product'
        ? dest.href
        : undefined
  const when = short(w.time) === 'now' ? 'just now' : `${short(w.time)} ago`

  const title = who + ' ' + sentence(w.type) + (w.title ? ' · ' + w.title : '')
  return (
    <ListGroup.Item>
      <Prose>
        <Avatar
          name={who}
          seed={agent?.id ?? who}
          kind={w.actor.kind === 'agent' ? 'agent' : 'person'}
        />
        {href ? (
          <InlineLink href={href}>{title}</InlineLink>
        ) : (
          <Text>{title}</Text>
        )}
        <Text
          color="supporting"
          title={w.traceId ? 'Trace ' + w.traceId : undefined}
        >
          {appName(w.app)} · {when}
        </Text>
      </Prose>
    </ListGroup.Item>
  )
}
