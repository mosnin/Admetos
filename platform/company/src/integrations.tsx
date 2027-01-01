import { useEffect, useState } from 'react'
import { ListGroup, Text } from '@orbit/core'
import { Button } from '@orbit/core/screens/button-clean'
import { Select } from '@orbit/core/screens/select-clean'
import { TextField } from '@orbit/core/screens/text-field-clean'
import { EmptyState } from '@orbit/core/screens/empty-state-clean'
import DotLoader from '@orbit/core/bencho/dot-loader'
import { Prose, Section } from '@apollo/src/components/docs/Section'
import { integrations as act, issue } from './api'
import { supported } from './model'

const brand = (slug: string) =>
  supported[slug.toLowerCase().replace(/[^a-z0-9]/g, '')] || label(slug)
type Catalog = {
  accounts: { id: string; slug: string }[]
  catalog: { id: string; name: string; slug: string }[]
}
type Field = { name: string; label: string; required: boolean; type: string }
type Types = {
  choices: { slug: string; name: string; fields: Field[] }[]
  active: { id: string; slug: string }[]
}
const label = (s: string) =>
  s.replaceAll('_', ' ').replace(/^./, (x) => x.toUpperCase())
export function Integrations({ reload }: { reload: () => Promise<void> }) {
  const [message, tell] = useState('')
  const [list, set] = useState<Catalog>(),
    [error, fail] = useState(false)
  const [account, show] = useState(''),
    [triggers, replace] = useState<Types>(),
    [type, pick] = useState(''),
    [busy, lock] = useState(false)
  const [revision, refresh] = useState(0)
  const selected = triggers?.choices.find((t) => t.slug === type)
  useEffect(() => {
    let ignore = false
    act(account ? { op: 'triggers', account } : { op: 'list' })
      .then((response) => {
        if (ignore) return
        fail(false)
        if (account) replace(response as Types)
        else set(response as Catalog)
      })
      .catch(() => {
        if (!ignore) fail(true)
      })
    return () => {
      ignore = true
    }
  }, [account, revision])
  async function run(op: Record<string, unknown>) {
    if (busy) return
    tell('')
    lock(true)
    fail(false)
    try {
      const result = (await act(op)) as { url?: string }
      if (result.url) {
        const address = new URL(result.url)
        if (address.protocol !== 'https:')
          throw Error('Invalid authorization URL')
        location.assign(address.href)
        return
      }
      if (op.op === 'test') {
        await reload()
        tell('Test run recorded.')
      }
      if (op.op === 'link') {
        tell('Connected ' + brand(String(op.config)) + '.')
      }
      pick('')
      refresh((x) => x + 1)
    } catch (e) {
      tell(issue(e))
    } finally {
      lock(false)
    }
  }

  const available =
    list?.catalog.filter(
      (c) => !list.accounts.some((a) => a.slug === c.slug),
    ) ?? []
  const active = list?.accounts.find((a) => a.id === account)
  const [config, choose] = useState('')
  const options =
    triggers?.choices.filter(
      (t) => !triggers.active.some((x) => x.slug === t.slug),
    ) ?? []
  return (
    <Prose>
      {error && (
        <EmptyState
          title="Couldn’t verify the connection"
          action={
            <Button
              onClick={() => {
                fail(false)
                refresh((v) => v + 1)
              }}
            >
              Check again
            </Button>
          }
        />
      )}
      {message && <Text role="status">{message}</Text>}
      {!error && (!list || (active && !triggers)) && <DotLoader />}
      {active ? (
        <Section title={brand(active.slug)}>
          <Button
            variant="secondary"
            onClick={() => {
              fail(false)
              pick('')
              show('')
              replace(undefined)
              tell('')
            }}
          >
            All integrations
          </Button>
          {triggers &&
            (triggers.active.length ? (
              <ListGroup>
                {triggers.active.map((t) => (
                  <ListGroup.Item key={t.id}>
                    <Prose>
                      <Text>
                        {triggers.choices.find((x) => x.slug === t.slug)
                          ?.name ?? label(t.slug)}
                      </Text>
                      <Button
                        disabled={busy}
                        variant="secondary"
                        onClick={() =>
                          run({ op: 'test', account, instance: t.id })
                        }
                      >
                        Test trigger
                      </Button>
                      <Button
                        disabled={busy}
                        variant="destructive"
                        onClick={() =>
                          run({ op: 'disable', account, instance: t.id })
                        }
                      >
                        Disable trigger
                      </Button>
                    </Prose>
                  </ListGroup.Item>
                ))}
              </ListGroup>
            ) : (
              <Text>No active triggers.</Text>
            ))}
          {options.length > 0 && (
            <Select
              label="New trigger"
              placeholder="Select an event"
              value={type || null}
              options={options.map((t) => ({ value: t.slug, label: t.name }))}
              onChange={pick}
            />
          )}
          {selected &&
            (selected.fields.some(
              (f) =>
                !['boolean', 'string', 'number', 'integer'].includes(f.type),
            ) ? (
              <Text>This event requires additional configuration.</Text>
            ) : (
              <form
                key={type}
                onSubmit={(e) => {
                  e.preventDefault()
                  const form = new FormData(e.currentTarget)
                  const values = Object.fromEntries(
                    selected.fields.flatMap((f) => {
                      const v = form.get(f.name)
                      return v === '' || v == null
                        ? []
                        : [
                            [
                              f.name,
                              f.type === 'boolean'
                                ? v === 'true'
                                : f.type === 'string'
                                  ? v
                                  : Number(v),
                            ],
                          ]
                    }),
                  )
                  run({ op: 'enable', account, slug: type, values })
                }}
              >
                <Prose>
                  {selected.fields.map((f) =>
                    f.type === 'boolean' ? (
                      <Select
                        key={f.name}
                        name={f.name}
                        label={f.label}
                        required={f.required}
                        options={[
                          { value: 'true', label: 'Yes' },
                          { value: 'false', label: 'No' },
                        ]}
                      />
                    ) : (
                      <TextField
                        key={f.name}
                        label={f.label}
                        name={f.name}
                        required={f.required}
                        type={f.type === 'string' ? 'text' : 'number'}
                        step={f.type === 'integer' ? 1 : 'any'}
                      />
                    ),
                  )}
                  <Button type="submit" disabled={busy}>
                    Enable trigger
                  </Button>
                </Prose>
              </form>
            ))}
        </Section>
      ) : (
        list && (
          <>
            <Section title="Connected accounts">
              {list.accounts.length > 0 ? (
                <ListGroup>
                  {list.accounts.map((a) => (
                    <ListGroup.Item key={a.id}>
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          fail(false)
                          tell('')
                          show(a.id)
                        }}
                      >
                        {brand(a.slug)} triggers
                      </Button>
                    </ListGroup.Item>
                  ))}
                </ListGroup>
              ) : (
                <EmptyState title="No accounts connected" />
              )}
            </Section>
            {available.length > 0 && (
              <Section title="Add an integration">
                <Select
                  label="Service"
                  placeholder="Choose a service"
                  value={config || null}
                  onChange={choose}
                  options={available.map((c) => ({
                    value: c.id,
                    label: c.name || brand(c.slug),
                  }))}
                />
                <Button
                  disabled={busy || !available.some((a) => a.id === config)}
                  onClick={() => run({ op: 'link', config })}
                >
                  Connect account
                </Button>
              </Section>
            )}
          </>
        )
      )}
    </Prose>
  )
}
