// Apache-2.0 · Polar / Orbit, adapted for Admetos. See NOTICE.md.
import type { ReactNode } from 'react'
import { twMerge } from 'tailwind-merge'

export type PillColor = 'gray' | 'blue' | 'purple' | 'yellow' | 'red' | 'green'

export interface PillProps {
  children: ReactNode
  color: PillColor
  className?: string
}

export const Pill = ({ children, color, className }: PillProps) => {
  return (
    <span
      className={twMerge(
        'inline-flex items-center space-x-1 rounded-full px-1.5 py-0.5 text-xs font-medium whitespace-nowrap transition-all duration-(--orbit-duration-base)',

        color === 'blue'
          ? 'bg-blue-50 text-blue-800 dark:bg-blue-900 dark:text-blue-200'
          : '',
        color === 'gray'
          ? 'dark:bg-orbit-700 dark:text-orbit-200 bg-gray-100 text-gray-800'
          : '',
        color === 'purple'
          ? 'bg-purple-100 text-purple-800 dark:bg-purple-700 dark:text-purple-200'
          : '',
        color === 'yellow'
          ? 'bg-yellow-100 text-yellow-800 dark:bg-yellow-950 dark:text-yellow-200'
          : '',
        color === 'red'
          ? 'bg-red-100 text-red-800 dark:bg-red-700 dark:text-red-200'
          : '',
        color === 'green'
          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200'
          : '',
        className,
      )}
    >
      {children}
    </span>
  )
}
