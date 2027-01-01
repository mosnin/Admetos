import { Prose, Section } from '@apollo/src/components/docs/Section'
import { Text } from '@orbit/core'
import { Button } from '@orbit/core/screens/button-clean'
import { Checkbox } from '@orbit/core/screens/checkbox-clean'
import { Select } from '@orbit/core/screens/select-clean'
import { TextField } from '@orbit/core/screens/text-field-clean'
import { TextArea } from '@orbit/core/screens/text-area-clean'
import { useState } from 'react'
import {
  type Agent,
  type Spec,
  type Cloud,
  type Trigger,
  completed,
  ancestors,
  triggerName,
} from './model'
import { example } from './api'
function wakeId(w?: Trigger) {
  if (!w) return 'manual'
  if (w.kind === 'schedule')
    return w.cron === '0 * * * *'
      ? 'hour'
      : w.cron === '0 */4 * * *'
        ? 'four'
        : /^(\d+) (\d+) \* \* \*$/.test(w.cron)
          ? 'daily'
          : 'custom'
  if (w.kind === 'mention') return w.thread ? 'custom' : 'mention'
  if (w.kind === 'event' && w.type === completed && w.subject) return w.subject
  if (w.kind === 'event' && w.type.startsWith('com.admetos.preview.'))
    return w.type
  return w.subject ? 'custom' : w.kind
}
export function Editor({
  cloud,
  agent: a,
  busy,
  save,
  initial,
}: {
  cloud: Cloud
  agent?: Agent
  busy: boolean
  save: (body: Record<string, unknown>) => void
  initial?: string
}) {
  const [key] = useState(() => crypto.randomUUID())
  const [err, error] = useState('')
  const all = cloud.residents
  const w = a?.wakes[0],
    original = wakeId(w)
  const [wake, set] = useState(initial || original)
  const times = w?.kind === 'schedule' ? w.cron.split(' ') : ['0', '8']
  const b = a?.budget || {
    turnsPerDay: 100,
    stepsPerTurn: 8,
    toolCallsPerTurn: 6,
    microsPerDay: 5000000,
  }
  const targets = all.filter(
    (x) =>
      x.state !== 'stopped' &&
      x.id !== a?.id &&
      (!a || !ancestors(x.id, all).has(a.id)),
  )
  const free = example?.triggers() || []
  const existing =
    original === 'custom' ||
    (original.startsWith('urn:') && !targets.some((x) => x.urn === original)) ||
    (original.startsWith('com.') && !free.some((t) => t.type === original))
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        error('')
        const fd = new FormData(e.currentTarget),
          v = (k: string) => String(fd.get(k) || '').trim(),
          n = (k: string) => Number(v(k))
        const event = v('event')
        const tools = v('tools')
          .split(/[,\s]+/)
          .filter(Boolean)
        if (!v('name') || !v('instructions'))
          return error('Enter a name and instructions.')
        if (
          !/^[a-z0-9][a-z0-9-]{0,31}\/[A-Za-z0-9._:-]{1,96}$/.test(v('model'))
        ) {
          return error('Use provider/model for the model name.')
        }
        if (
          tools.length > 64 ||
          tools.some((t) => !/^[a-z][a-z0-9-]*_([a-z0-9_]+|\*)$/.test(t))
        ) {
          return error('Enter up to 64 tool names such as drive_read.')
        }
        if (
          (wake === 'event' || wake === 'quiet') &&
          !/^com\.admetos\.[a-z0-9_.*-]+$/.test(event)
        )
          return error('Enter an event such as com.admetos.drive.file.created.')
        const [h, m] = v('time').split(':').map(Number)
        const source: Trigger[] =
          wake === 'manual'
            ? []
            : wake === 'mention'
              ? [{ kind: 'mention' }]
              : wake === 'daily' || wake === 'hour' || wake === 'four'
                ? [
                    {
                      kind: 'schedule',
                      cron:
                        wake === 'daily'
                          ? m + ' ' + h + ' * * *'
                          : wake === 'four'
                            ? '0 */4 * * *'
                            : '0 * * * *',
                    },
                  ]
                : wake === 'quiet'
                  ? [
                      {
                        kind: 'quiet',
                        type: event,
                        afterSeconds: n('minutes') * 60,
                      },
                    ]
                  : wake === 'event'
                    ? [{ kind: 'event', type: event }]
                    : wake.startsWith('urn:')
                      ? [{ kind: 'event', subject: wake, type: completed }]
                      : wake.startsWith('com.')
                        ? [{ kind: 'event', type: wake }]
                        : w
                          ? [w]
                          : []
        const spec: Spec = {
          name: v('name'),
          instructions: v('instructions'),
          wakes: [...source, ...(a?.wakes.slice(1) || [])],
          owner: a?.owner || { kind: 'person', sub: cloud.subject },
          model: {
            ...a?.model,
            via: a?.model.via || 'admetos',
            model: v('model'),
          },
          autonomy: v('mode') as Spec['autonomy'],
          tools,
          budget: {
            turnsPerDay: n('turns'),
            microsPerDay: Math.round(n('cost') * 1e6),
            stepsPerTurn: n('steps'),
            toolCallsPerTurn: n('calls'),
          },
          reflect: fd.has('reflect'),
          ...(a?.triage ? { triage: a.triage } : {}),
          ...(a?.skills ? { skills: a.skills as Spec['skills'] } : {}),
        }
        save(
          a
            ? { op: 'update', id: a.id, version: a.version, spec }
            : { op: 'create', key, spec },
        )
      }}
    >
      <Prose>
        <TextField
          label="Name"
          autoFocus
          name="name"
          maxLength={80}
          required
          defaultValue={a?.name}
        />
        <TextArea
          label="Instructions"
          name="instructions"
          required
          maxLength={16384}
          defaultValue={a?.instructions}
        />
        <Select
          label="Start"
          value={wake}
          onChange={set}
          options={[
            { value: 'manual', label: 'On demand' },
            { value: 'hour', label: 'Every hour' },
            { value: 'four', label: 'Every four hours' },
            { value: 'daily', label: 'Daily' },
            { value: 'mention', label: 'When mentioned' },
            ...targets.map((t) => ({ value: t.urn, label: 'After ' + t.name })),
            ...free.map((t) => ({ value: t.type, label: t.name })),
            { value: 'event', label: 'On an event' },
            { value: 'quiet', label: 'After a period of silence' },
            ...(existing
              ? [{ value: original, label: triggerName(w, all) }]
              : []),
          ]}
        />
        {wake === 'daily' && (
          <TextField
            label="Time in UTC"
            name="time"
            type="time"
            required
            defaultValue={
              times[1].padStart(2, '0') + ':' + times[0].padStart(2, '0')
            }
          />
        )}
        {(wake === 'event' || wake === 'quiet') && (
          <TextField
            label="Event type"
            required
            name="event"
            defaultValue={
              w?.kind === 'event' || w?.kind === 'quiet'
                ? w.type
                : 'com.admetos.drive.file.created'
            }
          />
        )}
        {wake === 'quiet' && (
          <TextField
            label="Minutes of silence"
            required
            name="minutes"
            type="number"
            min="1"
            max="43200"
            step="any"
            defaultValue={w?.kind === 'quiet' ? w.afterSeconds / 60 : 60}
          />
        )}
        {a?.wakes.slice(1).map((t, i) => (
          <Text key={i}>Also starts · {triggerName(t, all)}</Text>
        ))}
        <Select
          label="Actions"
          name="mode"
          defaultValue={a?.autonomy || 'propose'}
          options={[
            { value: 'propose', label: 'Suggest only' },
            { value: 'act_with_approval', label: 'Use approval rules' },
            { value: 'act', label: 'Act within policy' },
          ]}
        />
        <TextField
          label="Daily limit ($)"
          type="number"
          min="0"
          max="500"
          step="0.000001"
          name="cost"
          defaultValue={b.microsPerDay / 1e6}
          required
        />
        <Section title="Model, tools and limits">
          <TextField
            name="model"
            label="Model"
            required
            defaultValue={a?.model.model || 'openai/gpt-4.1-mini'}
          />
          <TextField
            label="Allowed tools"
            name="tools"
            defaultValue={a?.tools.join(', ')}
            placeholder="drive_read, research_search"
          />
          {(
            [
              ['turns', 'Runs per day', 2000, b.turnsPerDay],
              ['steps', 'Steps per run', 32, b.stepsPerTurn],
              ['calls', 'Tool calls per run', 25, b.toolCallsPerTurn],
            ] as const
          ).map(([name, label, max, value]) => (
            <TextField
              key={name}
              label={label}
              name={name}
              type="number"
              min={name === 'calls' ? 0 : 1}
              max={max}
              required
              defaultValue={value}
            />
          ))}
          <Checkbox
            name="reflect"
            label="Propose new skills for review"
            defaultChecked={a?.reflect}
          />
        </Section>
        {err && (
          <Text role="alert" color="error">
            {err}
          </Text>
        )}
        <Button type="submit" disabled={busy}>
          {a ? 'Save changes' : 'Save draft'}
        </Button>
      </Prose>
    </form>
  )
}
