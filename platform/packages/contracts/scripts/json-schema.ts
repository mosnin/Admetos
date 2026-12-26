import { writeFileSync } from "node:fs";
import { z } from "zod";
import { AppManifest, CellLayout, EventEnvelope, RecordReceipt } from "../src/index.js";

const out = new URL("../../../schemas/", import.meta.url);
const write = (name: string, schema: z.ZodType) =>
  writeFileSync(new URL(name, out), JSON.stringify(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }), null, 2) + "\n");
write("admetos.app.schema.json", AppManifest);
write("event.schema.json", EventEnvelope);
write("cell-layout.v1.schema.json", CellLayout);
write("record-receipt.v1.schema.json", RecordReceipt);
