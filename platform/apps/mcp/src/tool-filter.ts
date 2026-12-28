import { AppId, CLIENT_TOOL_NAME, federatedToolName } from "@admetos/contracts";

export const TOOL_FILTER = "com.admetos/tool-filter";
export type ToolFilter = { app: string; names: ReadonlySet<string> };

/**
 * Optional single-page projection on /all. Never treat a malformed selector as
 * an unfiltered request. The caller supplies short names for a single product.
 * The returned names are fully qualified. Unknown metadata remains ignorable.
 */
export function readToolFilter(meta: unknown, limit: number): ToolFilter | null | undefined {
  if (!meta || typeof meta !== "object" || !Object.hasOwn(meta, TOOL_FILTER)) return;
  const value = (meta as Record<string, unknown>)[TOOL_FILTER];
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 2) return null;
  const { app, names } = value as Record<string, unknown>;
  if (typeof app !== "string" || !AppId.safeParse(app).success || !Array.isArray(names) || !names.length || names.length > limit)
    return null;
  const qualified = new Set<string>();
  for (const name of names) {
    if (typeof name !== "string" || !name || name.length > 64) return null;
    const full = federatedToolName(app, name);
    if (!CLIENT_TOOL_NAME.test(full) || qualified.has(full)) return null;
    qualified.add(full);
  }
  return { app, names: qualified };
}
