// The icon rule (docs/design/icons.md), checked over every file in the repository:
// the site at the root and the platform under platform/.
//   1. No icon library but Jiggicons: no import from lucide, tabler, phosphor,
//      react-icons, heroicons, hugeicons, radix icons, expo vector icons,
//      keyline or remix icons, and none of them in a package.json.
//   2. No sparkle or lightning icon, by id or name, in the icon manifest, an
//      import, a <jigg-icon>, or a site-kit nav entry.
//   3. None of the banned emoji in source files.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { companyMenu } from "../src/nav.js";
import { brands } from "../src/ecosystem.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

const LIBRARIES = /^(lucide(-react(-native)?)?|lucide-static|@tabler\/icons(-[a-z]+)?|@phosphor-icons\/[a-z-]+|react-icons(\/.*)?|@heroicons\/.+|@hugeicons\/.+|hugeicons-react|@radix-ui\/react-icons|@expo\/vector-icons(\/.*)?|@keyline-icons\/.+|@remixicon\/.+|remixicon)$/;
export const BANNED_NAME = /sparkle|magic|wand|lightning|zap|flash|thunder|bolt/i;
// Built from code points so this file does not trip its own rule.
const EMOJI = [0x2728, 0x26a1, 0x1fa84, 0x1f31f, 0x1f4ab].map((c) => String.fromCodePoint(c));

const SOURCE = /\.(m?[jt]sx?|cjs|html|css|scss|py|json|svg|astro|vue)$/;
const SKIP = /(^|\/)(node_modules|dist|\.wrangler)\/|(^|\/)(package-lock\.json|pnpm-lock\.yaml)$/;

export function violations(path: string, text: string): string[] {
  const found: string[] = [];
  const specifiers = [...text.matchAll(/(?:from\s*|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)].map((m) => m[1]!);
  for (const s of specifiers) if (LIBRARIES.test(s)) found.push(`${path}: imports ${s}; icons are Jiggicons`);
  if (path.endsWith("package.json")) {
    const pkg = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const name of Object.keys(pkg[field] ?? {})) if (LIBRARIES.test(name)) found.push(`${path}: depends on ${name}; icons are Jiggicons`);
    }
  }
  for (const m of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']([^"']*jiggicons[^"']*)["']/g)) {
    for (const name of m[1]!.split(",").map((n) => n.trim().split(/\s+as\s+/)[0]!.trim()).filter(Boolean)) {
      if (BANNED_NAME.test(name)) found.push(`${path}: imports ${name}; sparkle and lightning icons are banned`);
    }
  }
  for (const m of text.matchAll(/<jigg-icon[^>]*\bname=["']([^"']+)["']/g)) {
    if (BANNED_NAME.test(m[1]!)) found.push(`${path}: draws ${m[1]}; sparkle and lightning icons are banned`);
  }
  if (path.endsWith("jiggicons.icons.json")) {
    for (const id of (JSON.parse(text) as { icons: string[] }).icons) if (BANNED_NAME.test(id)) found.push(`${path}: lists ${id}; sparkle and lightning icons are banned`);
  }
  if (!path.endsWith(".md")) for (const e of EMOJI) if (text.includes(e)) found.push(`${path}: contains ${e}; sparkle and lightning emoji are banned`);
  return found;
}

function tracked(): string[] {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" });
  const self = "platform/packages/site-kit/test/icons.guard.test.ts"; // its own fixtures
  return out.split("\n").filter((f) => f && f !== self && SOURCE.test(f) && !SKIP.test(f) && existsSync(join(ROOT, f)));
}

describe("icons", () => {
  it("uses Jiggicons only, and no sparkle or lightning, anywhere in the repository", () => {
    const found = tracked().flatMap((f) => violations(f, readFileSync(join(ROOT, f), "utf8")));
    expect(found).toEqual([]);
  });

  it("gives every site-kit nav entry a Jiggicons id that is not banned", () => {
    for (const b of brands) for (const link of companyMenu(b)) if (link.icon) expect(link.icon).not.toMatch(BANNED_NAME);
  });

  it("catches a lucide import, a Sparkles icon and a sparkle emoji", () => {
    expect(violations("a.tsx", `import { Check } from "lucide-react";`)).toHaveLength(1);
    expect(violations("b.tsx", `import { Sparkles } from "jiggicons-react";`)).toHaveLength(1);
    expect(violations("c.ts", `const label = "New ${EMOJI[0]}";`)).toHaveLength(1);
    expect(violations("d.html", `<jigg-icon name="lightning"></jigg-icon>`)).toHaveLength(1);
    expect(violations("jiggicons.icons.json", JSON.stringify({ icons: ["bolt"] }))).toHaveLength(1);
    expect(violations("package.json", JSON.stringify({ dependencies: { "@tabler/icons-react": "1" } }))).toHaveLength(1);
    expect(violations("e.tsx", `import { Clock } from "jiggicons-react";`)).toEqual([]);
  });
});
