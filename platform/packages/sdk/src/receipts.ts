import {
  OperationKey, RecordReceipt, argumentsHash, canonicalJson, parseUrn, strongEtag,
} from "@admetos/contracts";
import { freezeJson, validateShape, type Application, type InputOf, type ToolDefinitions } from "./definition.js";
import { AdmetosError } from "./transport.js";

export const Expected = RecordReceipt.pick({
  orgId: true, subject: true, tool: true, principal: true, argumentsHash: true, requestHash: true, version: true,
});
const Fields = Expected.omit({ requestHash: true });
export type ExpectedCommit = ReturnType<typeof Expected.parse>;
export interface CommitScope {
  /** From the trusted session. Never copy either value out of the receipt under examination. */
  orgId: string;
  principal: RecordReceipt["principal"];
  expectedVersion: number;
  /** Optional only for a tool with a declared keyArgument. */
  idempotencyKey?: string;
  /** Only for calls that supply a conditional tag on the wire. */
  ifMatch?: string;
}

export type ReceiptComparison =
  | { kind: "match"; receipt: RecordReceipt }
  | { kind: "missing" | "invalid" | "mismatch" };

export async function bindRequest(fields: Omit<ExpectedCommit, "requestHash">, key: string, ifMatch?: string): Promise<ExpectedCommit> {
  const checked = Fields.parse(fields);
  const requestHash = await argumentsHash({
    protocol: "admetos.record.request.v1", ...checked, idempotencyKey: OperationKey.parse(key), ifMatch: ifMatch ?? null,
  });
  return freezeJson({ ...checked, requestHash });
}

/**
 * Capture before dispatch. Keep this expectation across a lost reply, including
 * the original version. Never derive the expected identity from the answer.
 */
export async function expectCommit<T extends ToolDefinitions, K extends keyof T & string>(
  app: Application<T>, tool: K, input: InputOf<T[K]>, scope: CommitScope,
): Promise<ExpectedCommit> {
  const spec = Object.hasOwn(app.tools, tool) ? app.tools[tool] : undefined;
  const { orgId, expectedVersion, idempotencyKey, ifMatch } = scope;
  const principal = Fields.shape.principal.parse(scope.principal);
  if (!spec?.policy.target || spec.policy.effect === "read" || spec.policy.effect === "external" ||
      (principal.kind === "agent" && !spec.agents) || !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 0 || expectedVersion >= Number.MAX_SAFE_INTEGER ||
      (ifMatch !== undefined && (!spec.acceptsIfMatch || !strongEtag(ifMatch)))) throw new AdmetosError("invalid_argument");
  const args = validateShape(spec.input, input);
  const subject = args?.[spec.policy.target.argument];
  const target = typeof subject === "string" && parseUrn(subject);
  const declared = spec.keyArgument && args?.[spec.keyArgument];
  const key = OperationKey.safeParse(idempotencyKey ?? declared).data;
  if (!args || typeof subject !== "string" || !target || target.app !== app.manifest.id ||
      !app.manifest.objects.some((o) => o.kind === target.kind) ||
      !key || (declared !== undefined && declared !== key)) throw new AdmetosError("invalid_argument");
  return bindRequest({ orgId, principal, subject, tool, version: expectedVersion + 1, argumentsHash: await argumentsHash(args) }, key, ifMatch);
}

/** Correlate evidence from an authenticated app. A match grants no new authority or proof of publication. */
export function compareReceipt(expected: ExpectedCommit, candidate: unknown): ReceiptComparison {
  const wanted = Expected.parse(expected);
  if (candidate === null) return { kind: "missing" };
  const parsed = RecordReceipt.safeParse(candidate);
  if (!parsed.success) return { kind: "invalid" };
  const receipt = parsed.data;
  const actual = Expected.strip().parse(receipt);
  return canonicalJson(wanted) === canonicalJson(actual)
    ? { kind: "match", receipt: freezeJson(receipt) } : { kind: "mismatch" };
}
