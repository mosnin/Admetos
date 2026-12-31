export function GroupSkeleton({ rows = 3, label = "Loading" }: { rows?: number; label?: string }) {
  return <div className="orbit-skeleton" role="status" aria-label={label}>
    {Array.from({ length: rows }, (_, i) => <span aria-hidden key={i}/>)}
  </div>;
}
