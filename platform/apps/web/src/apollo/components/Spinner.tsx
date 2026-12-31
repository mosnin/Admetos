// Apache-2.0 · Polar / Orbit, adapted for Admetos. See NOTICE.md.
import { LoaderCircle } from 'lucide-react'
import { twMerge } from 'tailwind-merge'

export const Spinner = () => {
  return (
    <LoaderCircle
      className="mr-3 -ml-1 h-5 w-5 motion-safe:animate-spin"
      aria-label="Loading"
      role="status"
    />
  )
}

export const SpinnerNoMargin = ({
  className = 'h-5 w-5',
}: {
  className?: string
}) => {
  return (
    <LoaderCircle
      className={twMerge('motion-safe:animate-spin', className)}
      aria-label="Loading"
      role="status"
    />
  )
}
