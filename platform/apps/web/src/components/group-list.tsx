import { Loading, Skeleton } from '@orbit/core/screens/skeleton-clean'
export function GroupSkeleton({
  rows = 3,
  label = 'Loading',
}: {
  rows?: number
  title?: boolean
  label?: string
}) {
  return (
    <Loading label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} line />
      ))}
    </Loading>
  )
}
