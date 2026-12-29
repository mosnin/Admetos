import { CLIENT_TOOL_NAME, Slug, federatedToolName, isMcpRead, nativeMcpName, resolveMcpName } from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import { modelOnly } from "./search-view.js";
import { LIST_PAGE_BUDGET, present, weight, type Tool } from "./catalog.js";
import type { CatalogApp } from "./gateway.js";

export interface ListPosition { after?: string; name?: string }

export function encodePosition({ after, name }: ListPosition) {
  return btoa(JSON.stringify(["tools", after ?? null, name ?? null]));
}

export function decodePosition(cursor: unknown): ListPosition | null {
  if (typeof cursor !== "string" || cursor.length > 512) return null;
  try {
    const tuple = JSON.parse(atob(cursor));
    if (!Array.isArray(tuple) || tuple.length !== 3 || tuple[0] !== "tools") return null;
    const [, after, name] = tuple;
    if (after !== null && !Slug.safeParse(after).success) return null;
    if (name !== null && (typeof name !== "string" || !CLIENT_TOOL_NAME.test(name) || !resolveMcpName(name))) return null;
    return after || name ? { after: after ?? undefined, name: name ?? undefined } : null;
  } catch {
    return null;
  }
}

/** A position carries no authority. Each new request reads Accounts again.
 * A finished product becomes the exclusive lower bound. Only a partially
 * consumed product needs the second, native-name component. */
export function nativePage(
  position: ListPosition, core: readonly Tool[], limit: number, enterprise: boolean,
  fresh?: (app: CatalogApp) => boolean,
  display = false,
) {
  const anchor = position.name ? resolveMcpName(position.name)?.appId : undefined;
  const tools = position.name || position.after ? [] : [...core];
  let remaining = LIST_PAGE_BUDGET - tools.length * 4096;
  let resume: ListPosition | undefined;
  let omitted = 0;
  let shortened = false;

  function spelling(id: string, name: string) {
    if (enterprise) return nativeMcpName(id, name);
    const canonical = federatedToolName(id, name);
    return CLIENT_TOOL_NAME.test(canonical) ? canonical : undefined;
  }

  function eligible(id: string, name: string) {
    return !anchor || id > anchor || (id === anchor && name > position.name!);
  }

  return {
    anchor, tools,
    get omitted() { return omitted; },
    /** Align reusable discovery misses to full batches. Without reuse,
     * schedule only the prefix that could fill the remaining slots.
     * Declarations cannot promise visibility. Shorten at most one wave,
     * so even a sparse listing adds at most one wave per request. */
    width(apps: CatalogApp[], start: number, maximum: number) {
      const n = Math.min(maximum, apps.length - start);
      if (!enterprise || shortened) return n;
      if (fresh) {
        let cached = 0;
        while (cached < n && fresh(apps[start + cached]!)) cached++;
        if (cached > 0 && cached < n) shortened = true;
        return cached || n;
      }
      let slots = limit - tools.length;
      for (let i = 0; i < n - 1; i++) {
        const app = apps[start + i]!;
        for (const declaration of app.tools ?? []) {
          if (app.requireChangeReview && !isMcpRead(declaration)) continue;
          const name = spelling(app.id, declaration.name);
          if (name && eligible(app.id, name) && --slots === 0) {
            shortened = true;
            return i + 1;
          }
        }
      }
      return n;
    },

    /** Only the live, validated listing can contribute output. Sort each
     * product independently since Accounts supplies increasing app IDs. */
    add(app: CatalogApp, row: Tool[], before: string | undefined, following: boolean) {
      const candidates: { name: string; tool: Tool }[] = [];
      const declarations = new Map(app.tools?.map(t => [t.name, t]));
      for (const tool of row) {
        if (app.requireChangeReview && !isMcpRead(declarations.get(tool.name))) continue;
        const name = spelling(app.id, tool.name);
        if (!name) omitted++;
        else if (eligible(app.id, name)) candidates.push({ name, tool });
      }
      candidates.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      let last: string | undefined;
      for (const { name, tool } of candidates) {
        const cost = weight(tool) + 512 + (display ? 64 : 0);
        if (remaining < cost || tools.length >= limit) {
          // Even the largest accepted tool fits beside the static core.
          // If this product hasn't contributed yet, resume before it.
          if (!last && !before) throw new Error("Native page cannot fit a tool");
          resume = { after: before, name: last };
          return true;
        }
        remaining -= cost;
        const view = present(tool, declarations.get(tool.name), enterprise);
        if (name.startsWith("D_")) {
          view._meta = { ...(record(view._meta) ? view._meta : {}), "com.admetos/canonical-name": federatedToolName(app.id, tool.name) };
        }
        tools.push(display ? modelOnly({ ...view, name }) : { ...view, name });
        last = name;
      }
      if (tools.length < limit) return false;
      if (following) resume = { after: app.id };
      return true;
    },

    next(directoryNext?: string) {
      if (resume) return encodePosition(resume);
      if (!directoryNext) return;
      // An older cursor may have a distant window boundary. Insertions
      // before its anchor must not replay names on an intermediate page.
      const name = anchor && directoryNext < anchor ? position.name : undefined;
      return encodePosition({ after: directoryNext, name });
    },
  };
}
