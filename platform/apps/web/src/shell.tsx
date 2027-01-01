import { type ReactNode, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { OrbitIcon } from '@orbit/core/icons'
import { Workspace, Standalone, icons } from '../../../apollo/screen'
import type { Viewer } from './client/types'
import { InboxBell } from './components/collab'
import { useResource } from './lib/data'
import {
  clientPage,
  identity,
  productPage,
  switchWorkspaceUrl,
  workspacePage,
} from './lib/dashboard'
import { appName } from './lib/format'
import { accountsUrl } from './lib/links'
import { ShellContext, useShell } from './lib/shell-context'
export { useShell }

const {
  Home,
  Grid2x2,
  Folder,
  Clock,
  Bot,
  ShieldCheck,
  Key,
  Mail,
  WorkspacePlug,
  Users,
  CreditCard,
  Settings,
} = icons
const entry = (
  label: string,
  icon: OrbitIcon,
  href: string,
  external = false,
) => ({ label, icon, href, external })
export function Shell({
  children,
  viewer,
}: {
  children: ReactNode
  viewer: Viewer
}) {
  const setup = useResource('setup', (c) => c.setup())
  const services = setup.data?.services
  const [crumb, setCrumb] = useState<string | null>(null)
  const [slot, mount] = useState<HTMLElement | null>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const ws = viewer.workspace,
    admin = ws.role !== 'member'
  const areas = [
    {
      id: 'workspace',
      label: 'Workspace',
      items: [
        entry('Home', Home, '/'),
        entry('Products', Grid2x2, workspacePage(ws.slug, 'products'), true),
        ...(viewer.services?.drive !== false
          ? [entry('Drive', Folder, '/drive')]
          : []),
        viewer.services?.events === false
          ? entry('Activity', Clock, workspacePage(ws.slug, 'activity'), true)
          : entry('Activity', Clock, '/work'),
      ],
    },
    {
      id: 'agents',
      label: 'Agents',
      items: [
        entry('Agent access', Bot, workspacePage(ws.slug, 'agents'), true),
        ...(setup.data && services?.approvals !== false
          ? [
              entry(
                'Approvals',
                ShieldCheck,
                workspacePage(ws.slug, 'approvals'),
                true,
              ),
            ]
          : []),
        entry('AI clients', Key, clientPage(ws.slug), true),
        ...(services?.messaging
          ? [entry('Messaging', Mail, identity + '/messaging', true)]
          : []),
      ],
    },
    {
      id: 'manage',
      label: 'Manage',
      items: [
        ...(setup.data && services?.connections !== false
          ? [entry('Connections', WorkspacePlug, '/connections')]
          : []),
        ...(!ws.personal ? [entry('Members', Users, '/org')] : []),
        ...(admin && viewer.services?.billing !== false
          ? [entry('Billing', CreditCard, '/billing')]
          : []),
        ...(admin
          ? [entry('Audit log', ShieldCheck, '/governance/audit')]
          : []),
        entry(
          'Workspace settings',
          Settings,
          accountsUrl(ws, 'members') + (admin ? '#settings' : ''),
          true,
        ),
      ],
    },
  ]

  const products = setup.data?.products ?? []
  const directory = setup.data?.directory
  const connected = products
    .filter((id) => !directory || directory.some((p) => p.id === id))
    .map((id) => ({
      name: directory?.find((p) => p.id === id)?.name ?? appName(id),
      href: productPage(ws.slug, id),
    }))
  const pages = areas.flatMap((group) => group.items)
  if (connected.length < products.length)
    pages.push(
      entry(
        'Other connected apps',
        WorkspacePlug,
        accountsUrl(ws, 'members') + '#apps',
        true,
      ),
    )
  const active = pages.find(
    (p) => !p.external && p.href === location.pathname,
  )?.label
  const title = crumb || active || ws.name
  useEffect(() => {
    document.title = title + ' · Admetos'
  }, [title])
  return (
    <ShellContext.Provider
      value={{ viewer, setup, openNav: () => {}, setCrumb, headerSlot: slot }}
    >
      <Workspace
        title={title}
        active={active}
        workspace={setup.data?.workspaceName || ws.name}
        pages={pages}
        user={viewer.person}
        connected={connected}
        switcher={switchWorkspaceUrl}
        profile={accountsUrl(ws, 'account')}
        logout="/auth/logout"
        navigate={(href) => {
          if (pages.some((page) => page.href === href && !page.external))
            navigate(href)
          else window.location.assign(href)
        }}
        actions={
          <>
            <span ref={mount} />
            <InboxBell />
          </>
        }
      >
        <Standalone wide>{children}</Standalone>
      </Workspace>
    </ShellContext.Provider>
  )
}
