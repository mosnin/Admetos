// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * Theme tokens for the trust page and the reviewer portal. Customisation is
 * token-based: neither people nor agents can inject CSS, HTML or script.
 * Every token is checked against a strict grammar and compiled to CSS
 * custom properties on the server.
 *
 * Changes from Atrium: properties are `--cnd-*`; the logo is a Drive file
 * URN in Candor's app space, not a document id; the default headline is
 * "Security"; there is no "powered by" switch; the contrast lint is kept.
 */
import { driveFileIdOf } from "@admetos/contracts";
import { z } from "zod";

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "colors must be #RRGGBB");
export const FONT_FAMILIES = ["system", "inter", "serif", "mono", "rounded", "grotesk"] as const;

const FONT_STACKS: Record<(typeof FONT_FAMILIES)[number], string> = {
  system: `-apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, system-ui, sans-serif`,
  inter: `Inter, ui-sans-serif, system-ui, sans-serif`,
  serif: `ui-serif, Georgia, Cambria, "Times New Roman", serif`,
  mono: `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`,
  rounded: `ui-rounded, "SF Pro Rounded", system-ui, sans-serif`,
  grotesk: `"Helvetica Neue", Helvetica, Arial, sans-serif`,
};

export const themeSchema = z
  .object({
    name: z.string().min(1).max(60).default("Default"),
    colors: z
      .object({
        primary: hex.default("#4f39f6"),
        accent: hex.default("#7ac6ed"),
        background: hex.default("#ffffff"),
        surface: hex.default("#f9fafb"),
        text: hex.default("#000000"),
        muted: hex.default("#606066"),
      })
      .strict()
      .default({ primary: "#4f39f6", accent: "#7ac6ed", background: "#ffffff", surface: "#f9fafb", text: "#000000", muted: "#606066" }),
    font: z.enum(FONT_FAMILIES).default("system"),
    radius: z.number().int().min(0).max(32).default(20),
    density: z.enum(["compact", "comfortable", "spacious"]).default("comfortable"),
    layout: z.enum(["centered", "split", "sidebar"]).default("centered"),
    /** A file in Candor's Drive app space, by URN; never a URL, so a theme cannot point a page at another host. */
    logoDriveUrn: z.string().max(200).refine((u) => driveFileIdOf(u) !== null, "the logo is a Drive file URN").nullable().default(null),
    copy: z
      .object({
        headline: z.string().max(140).default("Security"),
        subheadline: z.string().max(400).default(""),
        footer: z.string().max(400).default(""),
      })
      .strict()
      .default({ headline: "Security", subheadline: "", footer: "" }),
  })
  .strict();
export type Theme = z.infer<typeof themeSchema>;

export const defaultTheme = (): Theme => themeSchema.parse({});

function luminance(hexColor: string): number {
  const n = parseInt(hexColor.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** Accessibility lint: WCAG AA contrast for body text and primary buttons. */
export function themeWarnings(t: Theme): string[] {
  const w: string[] = [];
  if (contrastRatio(t.colors.text, t.colors.background) < 4.5) w.push("text/background contrast is below WCAG AA (4.5:1)");
  if (contrastRatio("#ffffff", t.colors.primary) < 3 && contrastRatio("#000000", t.colors.primary) < 3)
    w.push("primary color has poor contrast for button labels");
  return w;
}

/** Compile to CSS custom properties. Output only contains validated tokens. */
export function themeToCss(t: Theme): string {
  const pad = { compact: "0.5rem", comfortable: "0.875rem", spacious: "1.25rem" }[t.density];
  const onPrimary = contrastRatio("#ffffff", t.colors.primary) >= contrastRatio("#000000", t.colors.primary) ? "#ffffff" : "#000000";
  return [
    ":root{",
    `--cnd-primary:${t.colors.primary};`,
    `--cnd-on-primary:${onPrimary};`,
    `--cnd-accent:${t.colors.accent};`,
    `--cnd-bg:${t.colors.background};`,
    `--cnd-surface:${t.colors.surface};`,
    `--cnd-text:${t.colors.text};`,
    `--cnd-muted:${t.colors.muted};`,
    `--cnd-font:${FONT_STACKS[t.font]};`,
    `--cnd-radius:${t.radius}px;`,
    `--cnd-pad:${pad};`,
    "}",
  ].join("");
}
