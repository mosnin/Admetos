// Scope of the Files Worker only. An expired operator review never moves
// data or changes object identity. It changes what Storage can report.
export interface LocationEnv {
  FILES_STORAGE_JURISDICTION?: string;
  FILES_LOCATION_VALID_THROUGH?: string;
}
export function locationFor(env: LocationEnv) {
  const area = env.FILES_STORAGE_JURISDICTION;
  const date = env.FILES_LOCATION_VALID_THROUGH;
  if (!area && !date) return undefined;
  if (
    area !== "eu" ||
    !date ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return null;
  return { jurisdiction: area, validThrough: date } as const;
}
export function namespaceFor<T extends { jurisdiction: (region: "eu") => T }>(env: LocationEnv, namespace: T) {
  const location = locationFor(env);
  if (location === null) throw new Error("Invalid Files storage jurisdiction");
  return location ? namespace.jurisdiction(location.jurisdiction) : namespace;
}
