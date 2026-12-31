// Use the very same emitted module that ships to consumers.
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { ApprovalObservation, AppContract, AppManifest, ArchivedRecord, RecordArchive, RecordInventory, CatalogObservation, CatalogSelection, QualifiedCallV1, CellLayout, ConsumerBatch, ConsumerBinding, ConsumerRequest, EventEnvelope, FleetWindow, InstallationSnapshot, LayoutEntry, OwnerBinding, OwnerSplit, RangeBinding, RangePartition, RangeSplit, WriterJoin, PrincipalBatch, PrincipalBatchResult, PrincipalQuery, PrincipalDecision, RecordHold, RecordReceipt, RecordView, WorkloadWindow, WorkloadReport, PreparedOperationKey, WebhookRequest, WebhookBinding, WebhookPreparation, WebhookStatus } from "../dist/index.js";

import { MeterRequest, MeterReply, MeterRefusal } from "../dist/meter.js";
import { TransferPlan, StoppedTransfer, TransferRequest, TransferReply, TransferState } from "../dist/writer-transfer.js";

const out = new URL("../../../schemas/", import.meta.url);
const check = process.argv.includes("--check");
for (const [name, schema] of Object.entries({
  "admetos.app.schema.json": AppManifest,
  "app-contract.v1.schema.json": AppContract,
  "catalog-selection.v1.schema.json": CatalogSelection,
  "catalog-observation.v1.schema.json": CatalogObservation,
  "qualified-call.v1.schema.json": QualifiedCallV1,
  "event.schema.json": EventEnvelope,
  "consumer-request.v1.schema.json": ConsumerRequest,
  "consumer-binding.v1.schema.json": ConsumerBinding,
  "consumer-batch.v1.schema.json": ConsumerBatch,
  "webhook-request.v1.schema.json": WebhookRequest,
  "webhook-binding.v1.schema.json": WebhookBinding,
  "webhook-preparation.v1.schema.json": WebhookPreparation,
  "webhook-status.v1.schema.json": WebhookStatus,
  "cell-layout.v1.schema.json": CellLayout,
  "layout-entry.v1.schema.json": LayoutEntry,
  "fleet-window.v1.schema.json": FleetWindow,
  "workload-window.v1.schema.json": WorkloadWindow,
  "workload-report.v1.schema.json": WorkloadReport,
  "record-receipt.v1.schema.json": RecordReceipt,
  "record-inventory.v1.schema.json": RecordInventory,
  "archived-record.v1.schema.json": ArchivedRecord,
  "record-archive.v1.schema.json": RecordArchive,
  "record-hold.v1.schema.json": RecordHold,
  "approval-observation.v1.schema.json": ApprovalObservation,
  "record-view.v1.schema.json": RecordView,
  "prepared-operation-key.v1.schema.json": PreparedOperationKey,
  "owner-binding.v1.schema.json": OwnerBinding,
  "owner-split.v1.schema.json": OwnerSplit,
  "range-partition.v1.schema.json": RangePartition,
  "owner-binding.v2.schema.json": RangeBinding,
  "owner-split.v2.schema.json": RangeSplit,
  "owner-join.v1.schema.json": WriterJoin,
  "meter-request.v1.schema.json": MeterRequest,
  "meter-reply.v1.schema.json": MeterReply,
  "meter-refusal.v1.schema.json": MeterRefusal,
  "writer-transfer-plan.v1.schema.json": TransferPlan,
  "writer-transfer-stop.v1.schema.json": StoppedTransfer,
  "writer-transfer-request.v1.schema.json": TransferRequest,
  "writer-transfer-reply.v1.schema.json": TransferReply,
  "writer-transfer-state.v1.schema.json": TransferState,
  "installation-snapshot.v1.schema.json": InstallationSnapshot,
  "principal-query.v1.schema.json": PrincipalQuery,
  "principal-decision.v1.schema.json": PrincipalDecision,
  "principal-batch.v1.schema.json": PrincipalBatch,
  "principal-batch-result.v1.schema.json": PrincipalBatchResult,
})) {
  const text = JSON.stringify(z.toJSONSchema(schema, {
    io: schema === RecordView ? "output" : "input", unrepresentable: "any",
    ...(/^(writer-transfer|meter)-/.test(name) ? { reused: "ref" } : {}),
  }), null, 2) + "\n";
  const path = new URL(name, out);
  if (!check) writeFileSync(path, text);
  else if (readFileSync(path, "utf8") !== text) {
    console.error(name + " differs. Regenerate with pnpm --filter @admetos/contracts schemas and review the resulting contract.");
    process.exitCode = 1;
  }
}
