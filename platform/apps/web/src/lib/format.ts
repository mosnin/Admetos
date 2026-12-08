// Plain formatting for values that do not change in view. Numbers that change while someone looks at them
// go through <LiveNumber> instead (motion kit).
export const dollars = (micros: number) => micros / 1_000_000;

export function money(micros: number, opts: { cents?: boolean } = {}): string {
  const cents = opts.cents ?? Math.abs(micros) < 100_000_000;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }).format(dollars(micros));
}

export function relative(iso: string | null, now: number = Date.now()): string {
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
export function short(iso: string | null, now: number = Date.now()): string {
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
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("");
}

/** A product's app id as people read it. */
const APPS: Record<string, string> = { scalar: "Scalar", operate: "Operate", podium: "Podium", govern: "Govern", marketer: "Marketer", connections: "Connections", billing: "Billing", drive: "Drive", accounts: "Accounts", pipes: "Pipes", stored: "stored.to", symbolic: "Symbolic", cadre: "Cadre" };
export const appName = (id: string) => APPS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

/** `task.completed` reads "completed a task". */
export function sentence(type: string): string {
  const [noun = type, verb = ""] = type.split(".");
  const n = noun.replace(/_/g, " ");
  const v = verb.replace(/_/g, " ");
  return v ? `${v} ${/^[aeiou]/.test(n) ? "an" : "a"} ${n}` : n;
}
