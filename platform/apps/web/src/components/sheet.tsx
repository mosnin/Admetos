import type { ReactNode } from 'react'
import { Modal } from './ui'
export function Sheet({
  label,
  ...props
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  label?: string
  children: ReactNode
  aside?: ReactNode
  footer?: ReactNode
}) {
  return <Modal {...props} title={props.title ?? label} wide />
}
