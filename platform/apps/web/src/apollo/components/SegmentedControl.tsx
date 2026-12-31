// Apache-2.0 · Polar / Orbit, adapted for Admetos. See NOTICE.md.
import type { ReactNode } from 'react'
import { twMerge } from 'tailwind-merge'

interface SegmentedControlOption<T extends string> {
  value: T
  label: ReactNode
  accessibleName?: string
}

export interface SegmentedControlProps<T extends string> {
  options: SegmentedControlOption<T>[]
  value: T
  onChange: (value: T) => void
  label: string
  className?: string
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      className={twMerge('orbit-segments', className)}
    >
      {options.map((option) => (
        <button
          key={option.value}
          data-orbit-sound={value === option.value ? 'handled' : 'tab'}
          type="button"
          onClick={() => onChange(option.value)}
          aria-label={option.accessibleName}
          aria-pressed={value === option.value}
          className="min-w-11"
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
