// Plain formatting for values that do not change in view. Numbers that change while someone looks at them
// go through <LiveNumber> instead (motion kit).
export const dollars = (micros: number) => micros / 1_000_000;

/** The app's clock. Previews pin it to the fixtures' instant so "6 minutes ago" reads the same every run. */
let pinned: number | null = null;
export const now = () => pinned ?? Date.now();
export function pinClock(at: number | null): void {
  pinned = at;
}

export function money(micros: number, opts: { cents?: boolean } = {}): string {
  const cents = opts.cents ?? Math.abs(micros) < 100_000_000;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }).format(dollars(micros));
}

export function relative(iso: string | null, now: number = nowArg()): string {
  if (!iso) return "never";
  const s = Math.round((now - Date.parse(iso)) / 1000);
  const future = s < 0;
  const a = Math.abs(s);
  const say = (n: number, unit: string) => (future ? `in ${n} ${unit}${n === 1 ? "" : "s"}` : `${n} ${unit}${n === 1 ? "" : "s"} ago`);
  if (a < 45) return future ? "in a moment" : "just now";
  if (a < 3600) return say(Math.round(a / 60), "minute");
  if (a < 86_400) return say(Math.round(a / 3600), "hour");
  if (a < 86_400 * 14) return say(Math.round(a / 86_400), "day");
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Short form for dense rows: 4m, 3h, 2d. */
export function short(iso: string | null, now: number = nowArg()): string {
  if (!iso) return "";
  const a = Math.abs(Math.round((now - Date.parse(iso)) / 1000));
  if (a < 60) return "now";
  if (a < 3600) return `${Math.round(a / 60)}m`;
  if (a < 86_400) return `${Math.round(a / 3600)}h`;
  return `${Math.round(a / 86_400)}d`;
}

export function bytes(n: number | null): string {
  if (n === null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("");
}

/** Outside services a tool can reach, by the namespace its name starts with (vercel.promote_deployment). */
const VENDORS: Record<string, string> = { github: "GitHub", vercel: "Vercel", cloudflare: "Cloudflare", gmail: "Gmail", slack: "Slack", stripe: "Stripe", linear: "Linear", notion: "Notion" };
/** The outside service a held call reaches, or null when the tool acts inside the product itself. */
export const reachesOutTo = (tool: string): string | null => {
  const ns = /^([a-z][a-z0-9-]*)\./.exec(tool)?.[1];
  return ns && ns in VENDORS ? ns : null;
};

/** A product's app id as people read it. */
const APPS: Record<string, string> = { scalar: "Scalar", operate: "Operate", podium: "Podium", govern: "Govern", marketer: "Marketer", connections: "Connections", billing: "Billing", drive: "Drive", accounts: "Accounts", pipes: "Fabric1", overkill: "Heat Ray", companyos: "Company OS", stored: "Stored", tellme: "TellMe", symbolic: "Symbolic", cadre: "Cadre", ...VENDORS };
export const appName = (id: string) => Object.hasOwn(APPS,id) ? APPS[id]! : id.charAt(0).toUpperCase() + id.slice(1);

/** `task.completed` reads "completed a task". */
export function sentence(type: string): string {
  const [noun = type, verb = ""] = type.split(".");
  const n = noun.replace(/_/g, " ");
  const v = verb.replace(/_/g, " ");
  return v ? `${v} ${/^[aeiou]/.test(n) ? "an" : "a"} ${n}` : n;
}

function nowArg(): number {
  return now();
}

/** A moment as a dense table shows it: "Today, 2:56 PM", "Yesterday, 9:10 AM", "Dec 2, 4:00 PM". */
export function stamp(iso: string, at: number = now()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  const day = (x: number) => Math.floor(x / 86_400_000);
  const diff = day(at) - day(d.getTime());
  if (diff === 0) return `Today, ${time}`;
  if (diff === 1) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}, ${time}`;
}

/** Minutes until a time, as people say it: "42 min left", "5 h left". */
export function left(iso: string, at: number = now()): string {
  const m = Math.max(0, Math.round((Date.parse(iso) - at) / 60_000));
  if (m < 60) return `${m} min left`;
  if (m < 60 * 48) return `${Math.round(m / 60)} h left`;
  return `${Math.round(m / 1440)} days left`;
}
