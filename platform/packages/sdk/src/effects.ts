// Request-local evidence. A signal is unique to a handler and cannot keep the
// handler alive through this weak set. An earlier commit overrides a later
// claim that the operation was refused before any effect.
const committed = new WeakSet<AbortSignal>();

export function noteCommit(signal: AbortSignal) {
  committed.add(signal);
}

export function hasCommit(signal: AbortSignal): boolean {
  return committed.has(signal);
}
