import { useNavigate } from 'react-router'
import { brands } from '@admetos/site-kit'
import { SetupGuide } from '@orbit/core/screens/setup-guide-clean'
import { EmptyState } from '@orbit/core/screens/empty-state-clean'
import { Directory } from '../../../../apollo/directory'
import { Action } from '../../../../apollo/screen'
import { SETUP_STEPS, stepsDone } from '../lib/onboarding/steps'
import { productPage, workspacePage } from '../lib/dashboard'
import type { Home as HomeData } from '../client/types'
import { useShell } from '../shell'
import { useCrumb } from '../components/ui'
import { Load } from '../components/load'
import { appName, money } from '../lib/format'

export function subtitle(h: HomeData): string {
  const waiting = h.waiting.filter((a) => a.mayVote).length
  const working = h.agents.filter((a) => a.state === 'working').length
  const parts: string[] = []
  if (waiting)
    parts.push(
      `${waiting} ${waiting === 1 ? 'decision waits' : 'decisions wait'} on you`,
    )
  if (working)
    parts.push(`${working} ${working === 1 ? 'agent' : 'agents'} working`)
  if (h.spend.budgetMicros)
    parts.push(
      `${money(h.spend.periodSpendMicros)} of ${money(h.spend.budgetMicros)} spent this month`,
    )
  return parts.join(', ') || 'Nothing needs you'
}

export function HomePage() {
  const { viewer, setup } = useShell()
  const navigate = useNavigate()
  useCrumb('Home')
  if (!viewer || !setup) return null
  const ws = viewer.workspace
  const directory = workspacePage(ws.slug, 'products')
  return (
    <Load r={setup}>
      {(state) => {
        if (!state.done && ws.role !== 'member') {
          const done = stepsDone(state)
          const tasks = SETUP_STEPS.filter(
            (step) => !ws.personal || step.id !== 'people',
          ).map((step) => ({ ...step, done: done[step.id] }))
          return (
            <SetupGuide
              title="Set up your workspace"
              groups={[
                { id: 'setup', title: state.workspaceName || ws.name, tasks },
              ]}
              onChange={(next) => {
                const step = tasks.find((t) => next.includes(t.id) !== t.done)
                if (step) navigate('/welcome?step=' + step.id)
              }}
            />
          )
        }
        const products = Array.from(
          new Set([
            ...(state.directory ?? []).map((item) => item.id),
            ...state.products,
          ]),
        ).map((id) => {
          const item = state.directory?.find((p) => p.id === id)
          const brand = brands.find((b) => b.id === id)
          return {
            id,
            name: item?.name ?? brand?.name ?? appName(id),
            description: item?.tagline ?? brand?.tagline ?? '',
            category: brand?.category ?? 'Applications',
            connected: state.products.includes(id),
            available: true,
            href: productPage(ws.slug, id),
          }
        })
        return products.length ? (
          <Directory
            products={products}
            subtitle={'Review access for ' + ws.name + '.'}
            learn={directory}
            embedded
          />
        ) : (
          <EmptyState
            title="No products connected"
            action={<Action href={directory}>Browse products</Action>}
          />
        )
      }}
    </Load>
  )
}
