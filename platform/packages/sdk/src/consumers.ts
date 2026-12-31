/**
 * Named pull positions in the Events log. Persist the binding once.
 * Never recreate a missing position automatically in a delivery loop.
 */
export { consumerRegistry, pullConsumer } from "./consumer-client.js";
export type {
  ConsumerOptions, RegistryOptions, ConsumerConfig, ConsumerStatus, ConsumerRegistration,
  ConsumerRegistry, PullConsumer, LeaseChanges, PullOptions, FailurePage, FailureQuery, DeliveryFailure,
} from "./consumer-client.js";
export type { ConsumerBinding, ConsumerBatch, ConsumerLag } from "@admetos/contracts";
export { AdmetosError, type CallOptions } from "./transport.js";
export { consumerWorker } from "./consumer-worker.js";
export type { ConsumerWorker, ConsumerWorkerOptions, ConsumerAccess, ConsumerPass, DeliveryResult } from "./consumer-worker.js";
export type { InboxAddress, InboxOwner, InboxRouter, Reduction } from "./inbox-reduction.js";
