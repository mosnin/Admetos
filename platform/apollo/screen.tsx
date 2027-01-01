import { type ReactNode, useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useTheme } from 'next-themes'
import { Button, ProgressiveBlur } from '@orbit/core'
import {
  Bot,
  Clock,
  CreditCard,
  Folder,
  Grid2x2,
  Home,
  Key,
  Mail,
  Settings,
  ShieldCheck,
  Users,
  WorkspacePlug,
} from '@orbit/core/icons'
import AppShellFloating from '@orbit/core/screens/app-shell-floating'
import {
  Command,
  CommandList,
  CommandGroup,
  CommandItem,
  CommandInput,
  CommandEmpty,
} from '@orbit/ui/components/ui/command'
import { Dialog } from '@orbit/core/screens/dialog-clean'
import { OrbitThemeProvider } from '@apollo/src/app/providers'
import css from '@apollo/src/app/screens/[id]/preview.module.css'
import { usePreviewEdges } from '@apollo/src/app/screens/[id]/usePreviewEdges'
import '@orbit/core/effects.css'

// The containers used by Apollo's WorkspacePreview. Only page content and callbacks vary.
export function Screen({ children }: { children: ReactNode }) {
  return <div className={css.screen}>{children}</div>
}

export function Standalone({
  wide = false,
  children,
}: {
  wide?: boolean
  children: ReactNode
}) {
  return (
    <div className={css.standalone}>
      <div className={wide ? css.wide : css.narrow}>{children}</div>
    </div>
  )
}

export function mount(node: Element, content: ReactNode) {
  flushSync(() =>
    createRoot(node).render(
      <OrbitThemeProvider>
        {content}
        <ProgressiveBlur />
      </OrbitThemeProvider>,
    ),
  )
}

export type Page = { label: string; href: string; icon?: typeof Home }
export type Person = { name: string; email: string }
export type Destination = { name: string; href: string }
export const icons = {
  Home,
  Grid2x2,
  Folder,
  Key,
  Bot,
  Clock,
  Users,
  Settings,
  ShieldCheck,
  CreditCard,
  Mail,
  WorkspacePlug,
}

export function go(href: string) {
  window.location.assign(href)
}

export function Workspace({
  title,
  workspace,
  user,
  pages,
  connected = [],
  active,
  actions,
  children,
  logout = '/logout',
  profile = '/account',
  switcher = '/dashboard/workspaces',
  navigate = go,
}: {
  title: string
  workspace: string
  user: Person
  pages: Page[]
  connected?: Destination[]
  active?: string
  actions?: ReactNode
  children: ReactNode
  logout?: string
  profile?: string
  switcher?: string
  navigate?: (href: string) => void
}) {
  usePreviewEdges()
  const [search, showSearch] = useState(false)
  const { setTheme } = useTheme()
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey
      )
        return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (
          document.querySelector(
            'dialog[open],[role="dialog"][aria-modal="true"]',
          )
        )
          return
        event.preventDefault()
        event.stopPropagation()
        showSearch(true)
      }
    }
    document.addEventListener('keydown', shortcut, true)
    return () => document.removeEventListener('keydown', shortcut, true)
  }, [])
  const items = pages.map(({ label, icon }) => ({
    label,
    icon: icon ?? Grid2x2,
  }))
  const groups = connected.length
    ? [
        {
          label: 'Connected products',
          items: connected.map(({ name }) => ({ label: name, icon: Grid2x2 })),
        },
      ]
    : []
  const commands = [
    {
      id: 'workspace',
      label: 'Workspace',
      commands: pages.map(({ label, href, icon: Icon = Grid2x2 }) => ({
        label,
        id: href,
        icon: <Icon />,
      })),
    },
    {
      id: 'connected',
      label: 'Connected products',
      commands: connected.map(({ name, href }) => ({
        label: name,
        id: href,
        icon: <Grid2x2 />,
      })),
    },
  ].filter((group) => group.commands.length)
  function visit(label: string) {
    if (label === 'Switch workspace') return go(switcher)
    const href =
      pages.find((item) => item.label === label)?.href ??
      connected.find((item) => item.name === label)?.href
    if (href) return navigate(href)
    if (label === 'Profile') return go(profile)
    if (label === 'Integrations')
      return go(
        pages.find((p) => p.label === 'Connections')?.href ??
          '/dashboard/products',
      )
  }
  // The gallery search includes sample commands. Open the same command menu with
  // only destinations the signed-in user actually has, including keyboard use.
  return (
    <div
      className={css.screen}
      data-workspace-example="app-shell-floating"
      onClickCapture={(event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        if (
          target.closest(
            '.ui-as-side__search,button[aria-label="Search"].ui-as-icon-btn',
          )
        ) {
          event.stopPropagation()
          showSearch(true)
          return
        }
        const item = target
          .closest('[role="menuitem"],[role="menuitemradio"]')
          ?.textContent?.trim()
        if (!item) return
        if (item === 'Log out')
          document
            .querySelector<HTMLFormElement>('#sign-out-form')
            ?.requestSubmit()
        if (['Light', 'Dark', 'System'].includes(item))
          setTheme(item.toLowerCase())
        if (item === 'Documentation') go('https://docs.admetos.si/')
        if (item === 'Help & feedback') go('https://help.admetos.si/')
        if (item === 'Changelog') go('/changelog/')
        if (item === 'Download apps')
          go(
            pages.find((p) => p.label === 'Products')?.href ??
              '/dashboard/products',
          )
      }}
    >
      <AppShellFloating
        workspace={workspace}
        workspaceMeta=""
        user={user}
        active={active}
        onNavigate={visit}
        nav={items}
        groups={groups}
        projects={[]}
        sideCards={false}
        back={{ title: workspace, label: 'Switch workspace' }}
        header={{ title, actions }}
        defaultPanelOpen={false}
      >
        {children}
      </AppShellFloating>
      <form hidden method="post" action={logout} id="sign-out-form" />
      <Dialog open={search} onOpenChange={showSearch} title="Workspace">
        <Command label="Workspace">
          <CommandInput
            autoFocus
            placeholder="Find a page or connected product"
          />
          <CommandList>
            <CommandEmpty>No matching pages or products.</CommandEmpty>
            {commands.map((group) => (
              <CommandGroup key={group.id} heading={group.label}>
                {group.commands.map((command) => (
                  <CommandItem
                    key={command.id + ' ' + command.label}
                    value={group.id + ' ' + command.label}
                    onSelect={() => {
                      showSearch(false)
                      navigate(command.id)
                    }}
                  >
                    {command.icon}
                    {command.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </Dialog>
    </div>
  )
}

export function Action({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  return (
    <Button asChild>
      <a href={href}>{children}</a>
    </Button>
  )
}
