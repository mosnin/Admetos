import { AudioLines, CreditCard, FileSearch, Folder, Link2, Mail, Monitor, MessagesSquare, ShieldCheck, Wallet } from "lucide-react";

import companyosMark from "../../../../../public/brand/companyos.png";
import operateMark from "../../../../../public/brand/operate.svg";
import symbolicMark from "../../../../../public/brand/symbolic.png";
import marketerMark from "../../../../../public/brand/marketer.png";
import cadreMark from "../../../../../public/brand/cadre.png";
import chippiMark from "../../../../../public/brand/chippi.png";
import clustersMark from "../../../../../public/brand/clusters.svg";
import storedMark from "../../../../../public/brand/stored.png";
import scalarMark from "../../../../../public/brand/scalar.png";

const productMarks = new Map([
  ["companyos", companyosMark],
  ["operate", operateMark],
  ["symbolic", symbolicMark],
  ["marketer", marketerMark],
  ["cadre", cadreMark],
  ["chippi", chippiMark],
  ["clusters", clustersMark],
  ["stored", storedMark],
  ["scalar", scalarMark],
]);

const workspaceMarks = new Map([
  ["glove", Monitor], ["billing", Wallet], ["candor", ShieldCheck], ["cards", CreditCard], ["collab", MessagesSquare],
  ["connections", Link2], ["drive", Folder], ["messaging", Mail], ["research", FileSearch],
]);

// Vendor paths are Simple Icons (CC0). Official product marks retain their brand colors.
const PATHS: Record<string, string> = {
  github:
    "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  vercel: "m12 1.608 12 20.784H0Z",
  cloudflare:
    "M16.5088 16.8447c.1475-.5068.0908-.9707-.1553-1.3154-.2246-.3164-.6045-.499-1.0615-.5205l-8.6592-.1123a.1559.1559 0 0 1-.1333-.0713c-.0283-.042-.0351-.0986-.021-.1553.0278-.084.1123-.1484.2036-.1562l8.7359-.1123c1.0351-.0489 2.1601-.8868 2.5537-1.9136l.499-1.3013c.0215-.0561.0293-.1128.0147-.168-.5625-2.5463-2.835-4.4453-5.5499-4.4453-2.5039 0-4.6284 1.6177-5.3876 3.8614-.4927-.3658-1.1187-.5625-1.794-.499-1.2026.119-2.1665 1.083-2.2861 2.2856-.0283.31-.0069.6128.0635.894C1.5683 13.171 0 14.7754 0 16.752c0 .1748.0142.3515.0352.5273.0141.083.0844.1475.1689.1475h15.9814c.0909 0 .1758-.0645.2032-.1553l.12-.4268zm2.7568-5.5634c-.0771 0-.1611 0-.2383.0112-.0566 0-.1054.0415-.127.0976l-.3378 1.1744c-.1475.5068-.0918.9707.1543 1.3164.2256.3164.6055.498 1.0625.5195l1.8437.1133c.0557 0 .1055.0263.1329.0703.0283.043.0351.1074.0214.1562-.0283.084-.1132.1485-.204.1553l-1.921.1123c-1.041.0488-2.1582.8867-2.5527 1.914l-.1406.3585c-.0283.0713.0215.1416.0986.1416h6.5977c.0771 0 .1474-.0489.169-.126.1122-.4082.1757-.837.1757-1.2803 0-2.6025-2.125-4.727-4.7344-4.727",
};

/** Products and vendors drawn as a letter on their identity fill. */
const MONOGRAM: Record<string, { fill: string; ink: string; glyph: string }> = {
  podium: { fill: "#1A73FF", ink: "#ffffff", glyph: "P" },
  pipes: { fill: "#0F766E", ink: "#ffffff", glyph: "P" },
  everest: { fill: "#7C3AED", ink: "#ffffff", glyph: "E" },
  openai: { fill: "#0D0D0D", ink: "#ffffff", glyph: "O" },
  anthropic: { fill: "#D97757", ink: "#1F1F1E", glyph: "A" },
  gmail: { fill: "#EA4335", ink: "#ffffff", glyph: "M" },
  slack: { fill: "#4A154B", ink: "#ffffff", glyph: "#" },
  linear: { fill: "#5E6AD2", ink: "#ffffff", glyph: "L" },
  notion: { fill: "#191919", ink: "#ffffff", glyph: "N" },
  stripe: { fill: "#635BFF", ink: "#ffffff", glyph: "S" },
  composio: { fill: "#111111", ink: "#ffffff", glyph: "C" },
};

const PLATFORM = new Set(["accounts", "events", "mcp", "admetos", "cloud"]);

export function BrandLogo({ brand, size = 20, className = "" }: { brand: string; size?: number; className?: string }) {
  const key = brand.toLowerCase();
  const box = { width: size, height: size };
  const picture = productMarks.get(key);
  if (picture || key === "govern" || key === "tellme") {
    const Fallback = key === "govern" ? ShieldCheck : AudioLines;
    return <span className={`product-mark mark-${key === "companyos" ? "company-os" : key} ${className}`} style={box} aria-hidden>
      {picture ? <img src={picture} loading="lazy" alt=""/> : <Fallback size={Math.round(size*.5)}/>}
    </span>;
  }
  const Symbol = workspaceMarks.get(key);
  if (Symbol) return <span aria-hidden className={`orbit-service-icon brand-tile ${className}`} data-app={key} style={box}><Symbol size={Math.round(size * 0.53)}/></span>;
  if (PLATFORM.has(key)) return <img src="/brand-mark-96.png" alt="" width={size} height={size} className={`shrink-0 rounded-full ${className}`} data-shape="circle" />;
  const d = PATHS[key];
  if (d)
    return (
      <span className={`brand-tile inline-grid shrink-0 place-items-center rounded-lg ${className}`} style={box} aria-hidden>
        <svg viewBox="0 0 24 24" width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} focusable="false">
          <path fill="currentColor" d={d} />
        </svg>
      </span>
    );
  const m = MONOGRAM[key] ?? { fill: "#71717A", ink: "#ffffff", glyph: (brand.charAt(0) || "?").toUpperCase() };
  return (
    <span className={`inline-grid shrink-0 place-items-center rounded-lg font-semibold leading-none ${className}`} style={{ ...box, background: m.fill, color: m.ink, fontSize: Math.round(size * 0.52) }} aria-hidden>
      {m.glyph}
    </span>
  );
}
