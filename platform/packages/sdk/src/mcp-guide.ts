import { record } from "./mcp-wire.js";

/** The host must supply a previously reviewed release entry and its
 * exact server. Never accept approval fields from a model or product. */
export type GatewayGuide = {
  server: string;
  skill: {
    uri: string;
    frontmatter: { name: string; description: string };
    resources: readonly { uri: string; size: number; digest: string }[];
  };
};

const common = /^admetos:\/\/skills\/admetos-[a-z-]{1,80}\/SKILL\.md$/;
const product = /^admetos:\/\/products\/admetos-app-[a-z][a-z0-9-]{0,38}[a-z0-9]\/SKILL\.md$/;
export function guideUri(input: unknown, allowProduct: boolean): input is string {
  return typeof input === "string" && input.length <= 192 && (common.test(input) || (allowProduct && product.test(input)));
}

const exact = (o: unknown, keys: string[]) => record(o) && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
const invalid = () => new TypeError("Invalid Admetos guide approval");
const changed = () => new Error("Unverified Admetos guide");

/** Capture all approved primitive values before I/O. Even if the host
 * edits its list during a request, the response must match the old entry.
 * No front matter execution, alternate resources, relative paths or links. */
export function approvedGuide(url: string, selection: GatewayGuide) {
  if (!exact(selection, ["server", "skill"]) || selection.server !== url ||
      !exact(selection.skill, ["uri", "frontmatter", "resources"])) throw invalid();
  const { uri, frontmatter, resources } = selection.skill;
  if (!guideUri(uri, true) || !exact(frontmatter, ["name", "description"]) ||
      !Array.isArray(resources) || resources.length !== 1 || !exact(resources[0], ["uri", "size", "digest"])) throw invalid();
  const { name, description } = frontmatter;
  const { size, digest, uri: file } = resources[0]!;
  const expected = uri.split("/")[3];
  if (file !== uri || name !== expected || typeof description !== "string" ||
      !/^[A-Z][A-Za-z0-9, .'()-]{1,510}\.$/.test(description) ||
      !Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 ||
      typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest)) throw invalid();
  const prefix = "---\nname: " + name + "\ndescription: " + description + "\n---\n\n# ";
  return {
    uri,
    async check(result: Record<string, unknown> | undefined, signal: AbortSignal) {
      signal.throwIfAborted();
      if (result?.cacheScope !== "private" || result.ttlMs !== 0 ||
          !Array.isArray(result.contents) || result.contents.length !== 1) throw changed();
      const item: unknown = result.contents[0];
      if (!record(item) || !exact(item, ["uri", "mimeType", "text"]) || item.uri !== uri ||
          item.mimeType !== "text/markdown" || typeof item.text !== "string" ||
          item.text.length > size || !item.text.startsWith(prefix)) throw changed();
      const text = item.text;
      const bytes = new TextEncoder().encode(text);
      if (bytes.length !== size || new TextDecoder("utf-8", { fatal: true }).decode(bytes) !== text) throw changed();
      const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      signal.throwIfAborted();
      if ("sha256:" + Array.from(sum, b => b.toString(16).padStart(2, "0")).join("") !== digest) throw changed();
      return { uri, name, digest, text };
    },
  };
}
