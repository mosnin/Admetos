import {
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
  useEffect,
} from 'react'
import { Text } from '@orbit/core'
import { Prose } from '@apollo/src/components/docs/Section'
import { Button as WorkspaceButton } from '@orbit/core/screens/button-clean'
import { IconButton as ActionButton } from '@orbit/core/screens/icon-button-clean'
import { Badge as StatusBadge } from '@orbit/core/screens/badge-clean'
import { Avatar as Person } from '@orbit/core/screens/avatar-clean'
import { SegmentedControl } from '@orbit/core/screens/segmented-control-clean'
import { EmptyState } from '@orbit/core/screens/empty-state-clean'
import { Dialog } from '@orbit/core/screens/dialog-clean'
import { Action } from '../../../../apollo/screen'
import type { ClientError } from '../client/port'
import { useShell } from '../lib/shell-context'
import type { OrbitIcon as Icon } from '@orbit/core/icons'

export function Avatar({
  actor,
  size = 32,
  online,
}: {
  actor: { type: 'user' | 'agent'; id?: string; name: string; orb?: number }
  size?: number
  online?: boolean
}) {
  return (
    <Person
      name={actor.name}
      seed={actor.id ?? actor.name}
      kind={actor.type === 'user' ? 'person' : 'agent'}
      size={size >= 40 ? 40 : size >= 32 ? 32 : size >= 24 ? 24 : 20}
      status={online == null ? undefined : online ? 'online' : 'away'}
    />
  )
}
type Variant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'danger'
  | 'success'
  | 'accent'
type Size = 'sm' | 'md' | 'lg' | 'icon'
export function Button({
  variant = 'secondary',
  size,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant
  size?: Size
  loading?: boolean
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    <WorkspaceButton
      {...rest}
      variant={
        variant === 'danger'
          ? 'destructive'
          : variant === 'success' || variant === 'accent'
            ? 'primary'
            : variant
      }
      size={size === 'icon' ? 'sm' : size}
    >
      {children}
    </WorkspaceButton>
  )
}
export function Modal({
  open,
  onClose,
  title,
  children,
  wide,
  footer,
  aside,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  children: ReactNode
  wide?: boolean
  footer?: ReactNode
  aside?: ReactNode
  bare?: boolean
  card?: boolean
}) {
  return (
    <Dialog
      open={open}
      title={title}
      onOpenChange={(v) => {
        if (!v) onClose()
      }}
      size={wide ? 'lg' : 'md'}
      footer={footer}
    >
      <Prose>
        {aside}
        {children}
      </Prose>
    </Dialog>
  )
}
export type BadgeTone =
  | 'muted'
  | 'live'
  | 'agent'
  | 'warn'
  | 'accent'
  | 'danger'
export function Badge({
  children,
  tone = 'muted',
  icon: Icon,
}: {
  children: ReactNode
  tone?: BadgeTone
  icon?: Icon
}) {
  const tones = {
    muted: 'neutral',
    live: 'success',
    agent: 'purple',
    warn: 'warning',
    accent: 'info',
    danger: 'danger',
  } as const
  return (
    <StatusBadge tone={tones[tone]} icon={Icon && <Icon />}>
      {children}
    </StatusBadge>
  )
}
export function Empty({
  icon,
  title,
  children,
  action,
}: {
  icon?: ReactNode
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <EmptyState title={title} text={children} icon={icon} action={action} />
  )
}
export function ErrorText({ error }: { error: string | null }) {
  return error ? (
    <Text role="alert" color="error">
      {error}
    </Text>
  ) : null
}
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: ReactNode; count?: number }[]
  label: string
}) {
  return (
    <SegmentedControl
      options={options}
      value={value}
      onChange={onChange}
      aria-label={label}
    />
  )
}
export function IconButton({
  icon: Icon,
  label,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: Icon; label: string }) {
  return <ActionButton {...rest} label={label} icon={<Icon />} />
}

export function useCrumb(title: string | null) {
  const { setCrumb } = useShell()
  useEffect(() => {
    setCrumb(title)
    return () => setCrumb(null)
  }, [title, setCrumb])
}

export const ERROR_COPY: Record<ClientError['code'], string> = {
  unauthenticated: 'Your session ended. Sign in again to continue.',
  forbidden: 'Your role in this workspace does not include this.',
  not_found: 'This no longer exists, or it belongs to another workspace.',
  conflict: 'Someone changed this while you were looking. Reload to see it.',
  invalid: 'That was not accepted. Check the name and try again.',
  full: 'Your workspace is out of storage. Free some space or raise the limit.',
  too_large: 'That file is larger than Drive takes.',
  unpaid: 'Your workspace needs credit to store more.',
  offline: 'You are offline. This will load when you are back.',
  unavailable: 'This could not load. Try again in a moment.',
  pending: 'Not connected yet.',
}

export function ErrorState({
  error,
  onRetry,
}: {
  error: ClientError
  onRetry?: () => void
}) {
  if (error.code === 'pending')
    return (
      <Empty
        title="This action is unavailable"
        action={
          <Action href={import.meta.env.BASE_URL}>Back to workspace</Action>
        }
      />
    )
  return (
    <div role="alert">
      <Empty
        title={error.code === 'offline' ? 'Offline' : 'Something went wrong'}
        action={
          onRetry &&
          error.code !== 'forbidden' &&
          error.code !== 'not_found' ? (
            <Button onClick={onRetry}>Try again</Button>
          ) : undefined
        }
      >
        {ERROR_COPY[error.code]}
      </Empty>
    </div>
  )
}
