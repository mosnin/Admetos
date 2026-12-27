import { ownerAlarms, type AlarmPort } from "@admetos/sdk/alarms";
import { serveApp, type AdmissionPort, type VerifierOptions } from "@admetos/sdk/app";
import type { ServiceMetric } from "@admetos/sdk/metrics";
import type { OutboxOptions } from "@admetos/sdk/outbox";
import type { AtomicStore } from "@admetos/sdk/storage";
import { notes } from "./contract.js";
import { createPublisher, noteHandlers, registry } from "./server.js";

interface OwnerHost extends VerifierOptions {
  store: AtomicStore;
  /** If supplied, budget the private owner independently of public ingress. */
  admission?: AdmissionPort;
  /** Optional synchronous observer. Do not block on export during a request. */
  onService?: (event: ServiceMetric) => void;
  /** Exclusive durable timer for this actor. Use the same instance for every producer and alarm. */
  timer: AlarmPort;
  /** Verify the actual service binding identity. Only reachable behind routeApp. */
  owns(name: string): boolean;
  /** Reauthorize locally at this owner. See registry.directory for principal checks. */
  access: ReturnType<typeof registry.directory>;
  /** Supply credentials on the server only, for this deployment. */
  publication: Omit<OutboxOptions, "app" | "current" | "store" | "now">;
  yieldMs?: number;
}

/**
 * Private record actor. Install and refresh the owner's grant projection before use.
 * Keep lifecycle ingress and its own coordinator at the appropriate directory.
 * This example retains receipts. Never expose maintenance on the public tool surface.
 */
export function createRecordOwner({ store, timer, owns, access, publication, yieldMs, ...auth }: OwnerHost) {
  if (typeof owns !== "function") throw new TypeError("Missing owner binding");
  const alarms = ownerAlarms({ appId: notes.manifest.id, store, timer, yieldMs });
  const events = createPublisher({ ...publication, store });
  const service = serveApp(notes, {
    ...auth, owns, authorize: access.authorize,
    handlers: noteHandlers({ store, alarms, current: access.current }),
  });
  return {
    fetch: service.fetch,
    next: alarms.next,
    repair: alarms.repair,
    alarm: () => alarms.wake(async () => {
      const erased = store.transaction((tx) => registry.eraseReceipts(tx, 100));
      const delivery = await events.drain({ limit: 4 });
      return { delivery, erased };
    }),
    // A private operator must authorize this workspace and event before calling.
    redrive: (org: string, id: string) => alarms.protect(() => events.redrive(org, id)),
  };
}
