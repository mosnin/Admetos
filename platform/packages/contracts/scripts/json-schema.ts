import { writeFileSync } from "node:fs";
import { z } from "zod";
import { AppManifest, EventEnvelope, McpBoundary, McpListSelection, McpPermit, McpCommandEvidence, McpOperationReport, McpAdoptionPlan, McpDefinitionPolicy } from "../src/index.js";

const out = new URL("../../../schemas/", import.meta.url);
const write = (name: string, schema: z.ZodType) =>
  writeFileSync(new URL(name, out), JSON.stringify(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }), null, 2) + "\n");
write("admetos.app.schema.json", AppManifest);
write("event.schema.json", EventEnvelope);
write("mcp-boundary.schema.json", McpBoundary);
write("mcp-permit.schema.json", McpPermit);
write("mcp-list-selection.schema.json", McpListSelection);
write("mcp-command-evidence.schema.json", McpCommandEvidence);
write("mcp-operation-report.schema.json", McpOperationReport);
write("mcp-plan.schema.json", McpAdoptionPlan);
write("mcp-definitions.schema.json", McpDefinitionPolicy);
