import { backgroundColors as surface, borderColors as border, borderRadii, fontFamilies, palette, shadows, textColors as text } from "../../.apollo/build/controls";

// Resolve the same StyleX tokens for components, native controls, modal layers and
// browser readers. The browser resolves light-dark() when the user switches theme.
export function applyApollo() {
  const tokens: Record<string, string> = {
    canvas: surface["background-secondary"],
    background: surface["background-primary"],
    card: surface["background-floating"],
    subtle: surface["background-secondary"],
    muted: surface["background-card"],
    sidebar: surface["background-secondary"],
    foreground: text["text-primary"],
    "muted-foreground": text["text-secondary"],
    faint: text["text-supporting"],
    border: border["border-primary"],
    "border-strong": border["border-separator"],
    primary: `light-dark(${palette.indigo600}, ${palette.indigo300})`,
    "primary-foreground": surface["background-primary"],
    accent: text["text-accent"],
    "accent-foreground": surface["background-primary"],
    destructive: text["text-danger"],
    floor: text["text-success"],
    queued: text["text-warning"],
    agent: text["text-accent"],
    sky: palette.indigo400,
    "seg-pill": surface["background-floating"],
    "brand-1": palette.indigo500,
    "brand-2": palette.indigo600,
    "brand-3": palette.indigo700,
    "file-accent": surface["background-accent"],
    "file-danger": surface["background-danger"],
    "file-success": surface["background-success"],
    "file-warning": surface["background-warning"],
    "ui-font": fontFamilies.sans,
    "ui-display": fontFamilies.display,
    "ui-mono": fontFamilies.mono,
    radius: borderRadii.s,
    "ui-radius": borderRadii.m,
    "ui-radius-large": borderRadii.l,
    "shadow-panel": shadows.m,
    "shadow-pill": shadows.s,
    "shadow-float": shadows.l,
    "shadow-modal": shadows.xl,
    "shadow-lit": shadows.s,
  };
  const root = document.documentElement;
  for (const [token, value] of Object.entries(tokens)) root.style.setProperty("--" + token, value);
  root.dataset.design = "apollo";
}
