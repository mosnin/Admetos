import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Prose } from '@apollo/src/components/docs/Section'
import { Text } from '@orbit/core'
import { useShell } from '../lib/shell-context'

export function PageHeader({
  title,
  subtitle,
  lead,
  children,
}: {
  title: ReactNode
  subtitle?: ReactNode
  lead?: ReactNode
  children?: ReactNode
}) {
  const { headerSlot } = useShell()
  return (
    <Prose>
      {lead}
      <Text variant="heading-s" as="h1">
        {title}
      </Text>
      {subtitle && <Text color="supporting">{subtitle}</Text>}
      {children && headerSlot ? createPortal(children, headerSlot) : children}
    </Prose>
  )
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <Text color="supporting">{children}</Text>
}
