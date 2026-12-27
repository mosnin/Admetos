import { durableOperations, operationId } from "../../src/operations.js";
export { OperationStore } from "../../src/operations.js";

/** Local workerd integration check. No platform network, account or secret. */
export default {
  async fetch(_: Request, env: { OPERATIONS: DurableObjectNamespace }) {
    const operations = durableOperations(env.OPERATIONS);
    const id = await operationId("tenant", { kind: "person", id: "user" }, "notes", "rename", crypto.randomUUID());
    const input = "sha256:" + "e".repeat(64);
    const before = await operations.status(id);
    const results = await Promise.all(Array.from({ length: 32 }, () => operations.reserve(id, input)));
    const conflict = await operations.reserve(id, "sha256:" + "b".repeat(64));
    const pending = await operations.status(id);
    await operations.complete(id, input);
    const after = await operations.reserve(id, input);
    return Response.json({
      before, owners: results.filter(x => x === "start").length,
      waiting: results.filter(x => x === "submitted").length, pending, conflict, after,
    });
  },
};
