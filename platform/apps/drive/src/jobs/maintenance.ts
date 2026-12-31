import { fileDiagnostic } from "../diagnostics.js";

type Step =
  | "expiry"
  | "holds"
  | "checks"
  | "versions"
  | "links"
  | "uploads"
  | "completions"
  | "multipart"
  | "objects"
  | "indexes"
  | "deletions"
  | "trash"
  | "folders"
  | "plans"
  | "search"
  | "sections"
  | "locations"
  | "covers"
  | "previews"
  | "memory";

type Failure = ReturnType<typeof fileDiagnostic> & { step: Step; count: number };

/** Only bounded, non-identifying fields can cross the scheduler boundary.
 * Never retain the original exception, which may include object content. */
export class MaintenanceError extends Error {
  constructor(readonly failures: Failure[]) {
    super("Files maintenance failed for " + failures.map((f) => f.step).join(", "));
    this.name = "MaintenanceError";
  }
}

/** Continue independent jobs in their defined order. A single transfer or
 * tenant can fail without preventing another queue from making progress.
 * The cron invocation still reports failure after all stages have run. */
export class Maintenance {
  private failures = new Map<Step, Failure>();

  async run<T>(step: Step, work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      const failure = this.failures.get(step);
      if (failure) failure.count++;
      else this.failures.set(step, { step, count: 1, ...fileDiagnostic(error) });
    }
  }

  finish() {
    if (this.failures.size) throw new MaintenanceError([...this.failures.values()]);
  }
}
