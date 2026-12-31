import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const platform = new URL("../../../", import.meta.url);
const guides = [
  "apps/drive/README.md",
  "docs/adr/0079-files-service-boundaries.md",
  "docs/design/files.md",
  "docs/design/files-uploads.md",
  "docs/design/files-panel.md",
  "docs/design/files-gateway.md",
  "docs/runbooks/files.md",
  "docs/runbooks/files-recovery.md",
  "docs/testing/files.md",
  "specs/tla/README.md",
];

// Only check local Markdown destinations. A release may be built offline.
// These guides use simple headings and relative links without spaces.
function brokenLinks(name: string) {
  const path = new URL(name, platform);
  const failures: string[] = [];
  const source = readFileSync(path, "utf8").replace(/```[\s\S]*?```/g, "");
  for (const [, ref] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (!ref || /^(?:[a-z]+:|\/\/)/i.test(ref)) continue;
    const target = new URL(ref, path);
    if (!existsSync(target)) {
      failures.push(ref);
      continue;
    }
    if (!target.hash || !target.pathname.endsWith(".md")) continue;
    const headings = [...readFileSync(target, "utf8").matchAll(/^#{1,6}\s+(.+)$/gm)];
    const slugs = headings.map(([, title]) =>
      title!
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .trim()
        .replaceAll(" ", "-"),
    );
    if (!slugs.includes(decodeURIComponent(target.hash.slice(1)))) failures.push(ref);
  }
  return failures;
}

describe("Files engineering documentation", () => {
  it.each(guides)("resolves local links in %s", (guide) => {
    expect(brokenLinks(guide)).toEqual([]);
  });
});
