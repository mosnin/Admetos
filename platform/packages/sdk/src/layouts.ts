import { AppId, LayoutEntry, OperationKey, Slug, canonicalJson } from "@admetos/contracts";
import { freezeJson } from "./definition.js";
import { geometry, type Geometry } from "./geometry.js";
import { storeKey, type AtomicStore, type StoreReader } from "./storage.js";

export { LayoutEntry };
export {
  reviewLayoutHistory, type LayoutDemand, type LayoutPrices, type LayoutHistoryInput, type LayoutHistoryReview,
  type LayoutScenario, type LayoutStepCost,
} from "./layout-history.js";
export {
  WorkloadReport, WorkloadWindow, workloadSurvey, type WorkloadOptions, type WorkloadPlan,
  type WorkloadStats, type WorkloadSurvey,
} from "./workload.js";

export interface LayoutJournalOptions {
  /** The one authoritative transaction owner for this app and independent rollout domain. */
  store: AtomicStore;
  appId: string;
  domain: string;
}

export type LayoutResult =
  | { kind: "recorded" | "existing"; entry: LayoutEntry }
  | { kind: "conflict"; revision: number };

/**
 * A control-plane journal for reviewed layouts. Keep it away from request
 * processing. A journal commit does not install a cut or move a writer.
 * Authenticate and authorize administrators before allowing access to it.
 */
export function layoutJournal(options: LayoutJournalOptions) {
  const { store } = options;
  const appId = AppId.parse(options.appId);
  const domain = Slug.parse(options.domain);
  const pointer = storeKey("layout-head", appId, domain);
  const at = (revision: number) => storeKey("layout-entry", appId, domain, String(revision));
  const id = (reference: string) => storeKey("layout-reference", appId, domain, reference);

  function revision(raw: string | undefined): number {
    if (raw === undefined) return 0;
    const n = Number(raw);
    if (String(n) !== raw || !Number.isSafeInteger(n) || n < 1) throw new Error("Invalid layout revision");
    return n;
  }

  function checked(tx: StoreReader, n: number): LayoutEntry {
    const item = LayoutEntry.parse(JSON.parse(tx.get(at(n)) ?? "null"));
    if (item.appId !== appId || item.domain !== domain || item.layout.revision !== n ||
        revision(tx.get(id(item.reference))) !== n) throw new Error("Inconsistent layout journal");
    return freezeJson(item);
  }

  /** Null means no recorded revision. The caller may not silently substitute an arbitrary cut. */
  function read(n?: number): LayoutEntry | null {
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 1)) throw new RangeError("Expected a positive revision");
    return store.transaction((tx) => {
      const head = revision(tx.get(pointer));
      return !head || (n !== undefined && n > head) ? null : checked(tx, n ?? head);
    });
  }

  /** A repeated reference can only recover the original entry. Read the head separately after a lost reply. */
  function record(expectedRevision: number, reviewed: Geometry["layout"], reference: string): LayoutResult {
    const layout = geometry(reviewed).layout;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || layout.revision !== expectedRevision + 1) {
      throw new RangeError("Record one successive revision");
    }
    OperationKey.parse(reference);
    return store.transaction((tx) => {
      const head = revision(tx.get(pointer));
      const seen = revision(tx.get(id(reference)));
      if (seen) {
        if (seen > head) throw new Error("Inconsistent layout head");
        const entry = checked(tx, seen);
        if (entry.reference !== reference) throw new Error("Inconsistent layout reference");
        return canonicalJson(layout) === canonicalJson(entry.layout)
          ? { kind: "existing", entry } : { kind: "conflict", revision: head };
      }
      if (head !== expectedRevision) return { kind: "conflict", revision: head };
      if (head) checked(tx, head);
      if (tx.get(at(layout.revision)) !== undefined) throw new Error("Inconsistent layout head");
      const entry = freezeJson(LayoutEntry.parse({
        entryVersion: 1, appId, domain, reference, layout, recordedAt: new Date().toISOString(),
      }));
      tx.put(at(layout.revision), JSON.stringify(entry));
      tx.put(id(reference), String(layout.revision));
      tx.put(pointer, String(layout.revision));
      return { kind: "recorded", entry };
    });
  }

  return Object.freeze({ read, record });
}
