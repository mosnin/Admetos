import { Text, ListGroup } from '@orbit/core'
import { Button as Control } from '@orbit/core/screens/button-clean'
import { Prose } from '@apollo/src/components/docs/Section'
import { TextArea } from '@orbit/core/screens/text-area-clean'
// A record's discussion: threads, mentions, reactions, resolve. Its own chunk, loaded the first time a record
// with a discussion opens (or while the browser is idle); components/collab.tsx draws it through a lazy wrapper.
import { type FormEvent, useId, useMemo, useRef, useState } from 'react'
import { splitMentions } from '@admetos/collab/mentions'
import {
  type CollabThread,
  type Subject,
  type Who,
  withMentions,
} from '../client/collab'
import { useCollab, useMentionable, useThreads } from '../lib/collab'
import { useOnline } from '../lib/data'
import { relative, short } from '../lib/format'
import { Face } from './collab'
import { Button } from './ui'

const QUICK = ['👍', '👀', '✅', '❤️']

/** A record's discussion: open threads, then resolved ones folded, then the composer. */
export function Discussion({ subject }: { subject: Subject | null }) {
  const port = useCollab()
  const { threads, failed, reload } = useThreads(subject)
  const [showResolved, setShowResolved] = useState(false)
  if (!port || !subject) return null
  const open = (threads ?? []).filter((t) => !t.resolved)
  const resolved = (threads ?? []).filter((t) => t.resolved)
  return (
    <section aria-label="Discussion">
      <Text as="h3" variant="heading-xs">
        Discussion
      </Text>
      {failed && threads === null ? (
        <Text as="p">
          Comments did not load.{' '}
          <Control variant="ghost" type="button" onClick={reload}>
            Try again
          </Control>
        </Text>
      ) : null}
      {open.map((t) => (
        <Thread key={t.id} t={t} />
      ))}
      {resolved.length ? (
        <>
          <Control
            variant="ghost"
            type="button"
            aria-expanded={showResolved}
            onClick={() => setShowResolved((s) => !s)}
          >
            {resolved.length} resolved
          </Control>
          {showResolved
            ? resolved.map((t) => <Thread key={t.id} t={t} />)
            : null}
        </>
      ) : null}
      <Composer
        label="Comment"
        placeholder="Comment, or @ to mention"
        onSend={(body) => port.start(subject, body)}
      />
    </section>
  )
}

function Thread({ t }: { t: CollabThread }) {
  const port = useCollab()!
  const online = useOnline()
  const [replying, setReplying] = useState(false)
  const [busy, setBusy] = useState(false)
  const toggle = async () => {
    setBusy(true)
    try {
      await port.resolve(t.id, !t.resolved)
    } finally {
      setBusy(false)
    }
  }
  return (
    <article>
      {t.comments.map((c) => (
        <Prose key={c.id}>
          <Face who={c.author} size={24} />
          <Prose>
            <Prose>
              <span>{c.author.name}</span>
              <time dateTime={c.at} title={relative(c.at)}>
                {short(c.at)}
              </time>
              {c.deleted ? null : (
                <span>
                  {QUICK.filter(
                    (e) => !c.reactions.some((r) => r.emoji === e),
                  ).map((e) => (
                    <Control
                      variant="ghost"
                      key={e}
                      type="button"
                      disabled={!online}
                      onClick={() => void port.react(c.id, e, true)}
                      aria-label={`React ${e}`}
                    >
                      {e}
                    </Control>
                  ))}
                </span>
              )}
            </Prose>
            {c.deleted ? <Text as="p">Deleted</Text> : <Body text={c.body} />}
            {c.deleted || c.reactions.length === 0 ? null : (
              <Prose>
                {c.reactions.map((r) => (
                  <Control
                    variant="ghost"
                    key={r.emoji}
                    type="button"
                    aria-pressed={r.mine}
                    disabled={!online}
                    onClick={() => void port.react(c.id, r.emoji, !r.mine)}
                    aria-label={`${r.emoji} ${r.count}${r.mine ? ', yours' : ''}`}
                  >
                    <span aria-hidden>{r.emoji}</span>
                    {r.count}
                  </Control>
                ))}
              </Prose>
            )}
          </Prose>
        </Prose>
      ))}
      <Prose>
        {t.resolved ? null : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setReplying((r) => !r)}
            aria-expanded={replying}
          >
            Reply
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={!online || busy}
          onClick={() => void toggle()}
        >
          {t.resolved ? 'Reopen' : 'Resolve'}
        </Button>
      </Prose>
      {replying && !t.resolved ? (
        <Composer
          label="Reply"
          placeholder="Reply"
          autoFocus
          onSend={async (body) => (
            await port.reply(t.id, body),
            setReplying(false)
          )}
        />
      ) : null}
    </article>
  )
}

/** A comment's text with its mentions drawn as names. */
function Body({ text }: { text: string }) {
  return (
    <Text as="p">
      {splitMentions(text).map((part, i) =>
        'text' in part ? (
          <span key={i}>{part.text}</span>
        ) : (
          <span key={i}>@{part.name}</span>
        ),
      )}
    </Text>
  )
}

/** A textarea that offers people and agents after `@`; picked names are sent as mention tokens. */
function Composer({
  label,
  placeholder,
  onSend,
  autoFocus,
}: {
  label: string
  placeholder: string
  onSend: (body: string) => Promise<unknown>
  autoFocus?: boolean
}) {
  const everyone = useMentionable()
  const online = useOnline()
  const id = useId()
  const ref = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState('')
  const [picked, setPicked] = useState<Who[]>([])
  const [query, setQuery] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const matches = useMemo(
    () =>
      query === null
        ? []
        : everyone
            .filter((w) => w.name.toLowerCase().includes(query.toLowerCase()))
            .slice(0, 6),
    [everyone, query],
  )

  const readQuery = (value: string, caret: number) => {
    const m = /(?:^|\s)@([^\s@]{0,40})$/.exec(value.slice(0, caret))
    setQuery(m ? m[1]! : null)
    setActive(0)
  }
  const pick = (w: Who) => {
    const el = ref.current
    const caret = el?.selectionStart ?? draft.length
    const before = draft
      .slice(0, caret)
      .replace(/@([^\s@]{0,40})$/, `@${w.name} `)
    const next = before + draft.slice(caret)
    setDraft(next)
    setPicked((p) => (p.some((x) => x.id === w.id) ? p : [...p, w]))
    setQuery(null)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(before.length, before.length)
    })
  }
  const send = async (e?: FormEvent) => {
    e?.preventDefault()
    const text = draft.trim()
    if (!text || busy) return
    setBusy(true)
    setFailed(false)
    try {
      await onSend(withMentions(text, picked))
      setDraft('')
      setPicked([])
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const list = `${id}-people`
  return (
    <form onSubmit={send}>
      <label htmlFor={id}>{label}</label>
      <Prose>
        <TextArea
          ref={ref}
          id={id}
          minRows={1}
          value={draft}
          autoFocus={autoFocus}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={matches.length > 0}
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={
            matches.length ? `${list}-${active}` : undefined
          }
          onChange={(e) => {
            setDraft(e.target.value)
            readQuery(e.target.value, e.target.selectionStart)
          }}
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setActive(
                  (a) =>
                    (a + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) %
                    matches.length,
                )
                return
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault()
                pick(matches[active]!)
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                setQuery(null)
                return
              }
            }
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault()
              void send()
            }
          }}
        />
        {matches.length ? (
          <div id={list} role="listbox" aria-label="Mention">
            <ListGroup>
              {matches.map((w, i) => (
                <ListGroup.Item key={w.id}>
                  <div
                    id={`${list}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseDown={(e) => {
                      e.preventDefault()
                      pick(w)
                    }}
                    onMouseEnter={() => setActive(i)}
                  >
                    <Prose>
                      <Face who={w} size={20} />
                      <span>{w.name}</span>
                      {w.kind === 'agent' ? (
                        <Text as="span" color="supporting">
                          Agent
                        </Text>
                      ) : null}
                    </Prose>
                  </div>
                </ListGroup.Item>
              ))}
            </ListGroup>
          </div>
        ) : null}
      </Prose>
      <Button
        type="submit"
        size="md"
        variant="primary"
        disabled={!online || busy || !draft.trim()}
      >
        Send
      </Button>
      {failed ? (
        <Text as="p" role="alert">
          That did not send. Try again.
        </Text>
      ) : null}
    </form>
  )
}
