import { type FormEvent, useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { AGENT_COLORS } from '@admetos/contracts'
import { Button, InlineLink, ListGroup, Text } from '@orbit/core'
import { Badge } from '@orbit/core/screens/badge-clean'
import { Avatar } from '@orbit/core/screens/avatar-clean'
import { TextField } from '@orbit/core/screens/text-field-clean'
import { TextArea } from '@orbit/core/screens/text-area-clean'
import { Select } from '@orbit/core/screens/select-clean'
import { SegmentedControl } from '@orbit/core/screens/segmented-control-clean'
import { EmptyState } from '@orbit/core/screens/empty-state-clean'
import DotLoader from '@orbit/core/bencho/dot-loader'
import { Prose, Section } from '@apollo/src/components/docs/Section'
import { Screen, Standalone, Action } from '../../../../apollo/screen'
import type {
  AiClient,
  SetupLedgerEntry,
  SetupState,
  Workspace,
} from '../client/types'
import { intentKey, useClient, useResource } from '../lib/data'
import { LEDGER_LINE } from '../lib/onboarding/ledger'
import {
  clientPage,
  identity,
  productPage,
  workspacePage,
} from '../lib/dashboard'
import { accountsUrl } from '../lib/links'
import { installFor, PRODUCTS, productName } from '../lib/onboarding/products'
import { SETUP_STEPS, type SetupStepId } from '../lib/onboarding/steps'

type Step = SetupStepId | 'done'
const ORDER: Step[] = [...SETUP_STEPS.map((s) => s.id), 'done']

const clients = [
  { value: 'claude', label: 'Claude' },
  { value: 'codex', label: 'Codex' },
  { value: 'grok', label: 'Grok' },
] satisfies { value: AiClient; label: string }[]
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const NAME_MAX = 60
const SAVE_FAILED = 'Setup could not be saved. Try again in a moment.'

interface Draft {
  workspaceName: string
  agentName: string
  orb: number
  client: AiClient | null
  invites: string[]
}

export function WelcomePage() {
  const setup = useResource('setup', (c) => c.setup())
  const viewer = useResource('viewer', (c) => c.viewer())
  useEffect(() => {
    document.title = 'Set up · Admetos'
  }, [])

  return (
    <Screen>
      <Standalone>
        {setup.status === 'ready' && viewer.status === 'ready' ? (
          <Flow
            state={setup.data}
            refresh={setup.reload}
            stale={!!setup.error}
            workspace={viewer.data.workspace}
            key={viewer.data.workspace.id}
            onSaved={setup.set}
          />
        ) : setup.status === 'error' || viewer.status === 'error' ? (
          <EmptyState
            title="Setup is unavailable"
            action={
              <Action href={identity + '/dashboard/workspaces'}>
                Choose a workspace
              </Action>
            }
          />
        ) : (
          <DotLoader />
        )}
      </Standalone>
    </Screen>
  )
}

function Flow({
  state,
  workspace,
  onSaved,
  refresh,
  stale,
}: {
  state: SetupState
  workspace: Workspace
  onSaved: (s: SetupState) => void
  refresh: () => void
  stale: boolean
}) {
  const { personal, slug } = workspace
  const client = useClient()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const asked = params.get('step') as Step | null
  // A personal workspace has no invitations (Accounts refuses them), so its setup ends at the client.
  const order = personal ? ORDER.filter((s) => s !== 'people') : ORDER
  const [ledger, setLedger] = useState<SetupLedgerEntry[] | null>(null)
  const step: Step =
    asked && order.includes(asked) && (asked !== 'done' || ledger)
      ? asked
      : 'workspace'
  const [opened, setOpened] = useState<string[]>([])
  const connected = state.products
  const choices = state.directory ?? PRODUCTS
  const nameFor = (id: string) =>
    choices.find((p) => p.id === id)?.name ?? productName(id)
  const [initial] = useState(state.products)
  // The server is authoritative on return from review. Use the same state
  // for focus, explicit refresh and workspace activity updates.
  useEffect(() => {
    if (step !== 'products') return
    const visible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('focus', visible)
    return () => {
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('focus', visible)
    }
  }, [refresh, step])
  const go = (s: Step) => {
    setFailed(false)
    setParams(s === 'workspace' ? {} : { step: s })
  }
  const [draft, setDraft] = useState<Draft>(() => ({
    workspaceName: state.workspaceName,
    agentName: '',
    orb: 0,
    client: state.client,
    invites: ['', '', ''],
  }))
  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [key] = useState(intentKey)

  const index = order.indexOf(step)
  const back =
    index > 0 && step !== 'done' && !busy
      ? () => go(order[index - 1]!)
      : undefined
  const next = () => go(order[index + 1]!)
  const name = draft.workspaceName.trim()
  const agentName = draft.agentName.trim()
  const invites = draft.invites.map((e) => e.trim()).filter(Boolean)
  const badInvite = invites.some((e) => !EMAIL.test(e))

  const save = async (over: {
    invites: string[]
    client?: AiClient | null
  }) => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      const out = await client.saveSetup(
        {
          workspaceName: name,
          products: [],
          agent:
            state.agent || !agentName
              ? null
              : { name: agentName, orb: draft.orb },
          client: over.client === undefined ? draft.client : over.client,
          invites: over.invites,
        },
        key,
      )
      onSaved({
        ...out.state,
        directory: state.directory,
        services: state.services,
      })
      const additions = out.state.products.filter((id) => !initial.includes(id))
      setLedger(
        additions.length
          ? [
              ...out.ledger,
              {
                code: 'products_installed',
                value: additions.map(nameFor).join(', '),
                href: workspacePage(slug, 'products'),
              },
            ]
          : out.ledger,
      )
      go('done')
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const finish = () => navigate('/', { replace: true })
  const reviewLink = (code: SetupLedgerEntry['code']) => {
    switch (code) {
      case 'workspace_named':
        return accountsUrl(workspace, 'members') + '#settings'
      case 'products_installed':
        return workspacePage(slug, 'products') + '&category=connected'
      case 'client_chosen':
        return clientPage(slug)
      case 'agent_created':
        return (
          workspacePage(slug, 'agents') +
          (state.agent ? '&agent=' + encodeURIComponent(state.agent.id) : '')
        )
      case 'people_invited':
        return accountsUrl(workspace, 'members') + '#members'
    }
  }
  const pending = opened.filter((id) => !connected.includes(id))
  const submit = (fn: () => void) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    fn()
  }

  const skipClient = () => {
    patch({ client: null })
    if (personal) void save({ invites: [], client: null })
    else next()
  }
  return (
    <>
      {back ? (
        <Button variant="secondary" onClick={back}>
          Back
        </Button>
      ) : (
        step !== 'done' && <Link to="/">Back to workspace</Link>
      )}
      {step !== 'done' && (
        <Text color="supporting">
          Step {index + 1} of {order.length - 1}
        </Text>
      )}
      {step === 'workspace' && (
        <Section
          title="Name your workspace"
          description={
            personal
              ? 'Only you can access this workspace.'
              : 'This name is visible to everyone in the workspace.'
          }
        >
          <form
            onSubmit={submit(() => {
              if (name && name.length <= NAME_MAX) next()
            })}
          >
            <Prose>
              <TextField
                label="Workspace name"
                name="workspaceName"
                autoFocus
                maxLength={NAME_MAX}
                required
                value={draft.workspaceName}
                onChange={(event) =>
                  patch({ workspaceName: event.target.value })
                }
              />
              <Button type="submit" disabled={!name || name.length > NAME_MAX}>
                Continue
              </Button>
            </Prose>
          </form>
        </Section>
      )}
      {step === 'products' && (
        <Section
          title="Connect products"
          description="Review each product’s permissions in a new tab. Return here to continue setup."
        >
          {choices.length ? (
            <ListGroup>
              {choices.map((p) => (
                <ListGroup.Item key={p.id}>
                  <Prose>
                    <InlineLink
                      href={productPage(slug, p.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() =>
                        setOpened((ids) =>
                          ids.includes(p.id) ? ids : [...ids, p.id],
                        )
                      }
                    >
                      {p.name}
                    </InlineLink>
                    <Badge
                      tone={connected.includes(p.id) ? 'success' : 'neutral'}
                    >
                      {connected.includes(p.id) ? 'Connected' : 'Review access'}
                    </Badge>
                  </Prose>
                </ListGroup.Item>
              ))}
            </ListGroup>
          ) : (
            <EmptyState
              title="No products available"
              text="You can still register an agent or connect an AI client."
            />
          )}
          <InlineLink
            href={workspacePage(slug, 'products')}
            target="_blank"
            rel="noopener noreferrer"
          >
            Browse all products
          </InlineLink>
          <Text role="status">
            {stale
              ? 'Access could not be refreshed.'
              : connected.length + ' connected'}
          </Text>
          <Button variant="secondary" onClick={refresh}>
            Refresh
          </Button>
          <Button onClick={next}>Continue</Button>
        </Section>
      )}
      {step === 'agent' &&
        (state.agent ? (
          <Section
            title={state.agent.name}
            description="Review this agent’s permissions before it starts work."
          >
            <Avatar
              name={state.agent.name}
              seed={state.agent.id}
              kind="agent"
            />
            <InlineLink
              href={
                workspacePage(slug, 'agents') +
                '&agent=' +
                encodeURIComponent(state.agent.id)
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              Review agent access
            </InlineLink>
            <Button onClick={next}>Continue</Button>
          </Section>
        ) : (
          <Section
            title="Register your first agent"
            description="Review what this agent can do in Govern after setup."
          >
            <form
              onSubmit={submit(() => {
                if (agentName) next()
              })}
            >
              <Prose>
                <TextField
                  label="Name"
                  name="agentName"
                  maxLength={40}
                  value={draft.agentName}
                  onChange={(e) => patch({ agentName: e.target.value })}
                  required
                  autoComplete="off"
                />
                <Select
                  label="Colour"
                  value={String(draft.orb)}
                  onChange={(value) => patch({ orb: Number(value) })}
                  options={AGENT_COLORS.map((label, i) => ({
                    label,
                    value: String(i),
                  }))}
                />
                <Button type="submit" disabled={!agentName}>
                  Continue
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    patch({ agentName: '' })
                    next()
                  }}
                >
                  Not now
                </Button>
              </Prose>
            </form>
          </Section>
        ))}
      {step === 'client' && (
        <Section
          title="Choose an AI client"
          description="Use your workspace’s configuration in your client. You can also find it under AI clients."
        >
          <SegmentedControl
            aria-label="AI client"
            options={clients}
            value={draft.client ?? undefined}
            onChange={(client) => patch({ client })}
          />
          {draft.client && (
            <TextArea
              key={draft.client}
              label="Configuration"
              readOnly
              value={installFor(draft.client, state.mcpUrl, slug).command}
            />
          )}
          {draft.client && (
            <TextField
              label="Workspace MCP server"
              readOnly
              copyable
              value={state.mcpUrl}
            />
          )}
          <Button
            disabled={!draft.client || busy}
            onClick={() => (personal ? void save({ invites: [] }) : next())}
          >
            {personal ? 'Finish' : 'Continue'}
          </Button>
          <Button disabled={busy} variant="ghost" onClick={skipClient}>
            Not now
          </Button>
        </Section>
      )}
      {step === 'people' && (
        <Section
          title="Invite people"
          description="They join this workspace and see what its agents do."
        >
          <form
            onSubmit={submit(() => {
              if (!badInvite) void save({ invites })
            })}
          >
            <Prose>
              {draft.invites.map((email, i) => (
                <TextField
                  key={i}
                  label={'Email ' + (i + 1)}
                  type="email"
                  placeholder="name@company.com"
                  value={email}
                  onChange={(e) =>
                    patch({
                      invites: draft.invites.map((v, j) =>
                        i === j ? e.target.value : v,
                      ),
                    })
                  }
                />
              ))}
              {badInvite && (
                <Text role="alert">Enter a valid email address.</Text>
              )}
              <Button
                type="submit"
                disabled={badInvite || busy || !invites.length}
              >
                Send invitations
              </Button>
              <Button
                variant="secondary"
                type="button"
                disabled={busy}
                onClick={() => void save({ invites: [] })}
              >
                I’ll do it later
              </Button>
            </Prose>
          </form>
        </Section>
      )}
      {failed && (
        <Text role="alert" color="error">
          {SAVE_FAILED}
        </Text>
      )}
      {step === 'done' && (
        <Section
          title="Workspace saved"
          description="Review access or return to your dashboard."
        >
          {!!ledger?.length && (
            <ListGroup>
              {ledger.map((item) => (
                <ListGroup.Item key={item.code}>
                  <Prose>
                    <Text>{LEDGER_LINE[item.code](item.value)}</Text>
                    <InlineLink href={reviewLink(item.code)}>Review</InlineLink>
                  </Prose>
                </ListGroup.Item>
              ))}
            </ListGroup>
          )}
          {pending.length > 0 && (
            <Section title="Products still disconnected">
              {pending.map((id) => (
                <InlineLink key={id} href={productPage(slug, id)}>
                  {nameFor(id)}
                </InlineLink>
              ))}
            </Section>
          )}
          <Button onClick={finish}>Open workspace</Button>
        </Section>
      )}
    </>
  )
}
