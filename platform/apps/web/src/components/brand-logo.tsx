import { Avatar } from "../../.apollo/build/controls";

const PLATFORM = new Set(["billing", "connections", "drive", "accounts", "events", "mcp", "cards", "admetos", "cloud", "messaging"]);

export function BrandLogo({ brand, size = 20, className = "" }: { brand: string; size?: number; className?: string }) {
  const key = brand.toLowerCase();
  if (PLATFORM.has(key)) return <picture className="contents"><img decoding="async" src={import.meta.env.BASE_URL + "brand-mark-96.png"} alt="" width={size} height={size} className={className}/></picture>;
  return <Avatar name={brand} seed={key} size={size >= 40 ? 40 : size >= 32 ? 32 : size >= 24 ? 24 : 20}/>;
}
