import { ArrowUpRight, BookKey, CheckCheck, KeyRound, LockKeyhole, ShieldCheck, Unplug, UsersRound } from "lucide-react";
import { accountOrigin } from "./clients";

export function permissionsUrl(slug: string) {
  return accountOrigin + "/mcp-permissions" + (slug ? "?org=" + encodeURIComponent(slug) : "");
}

export function Access({ slug, admin = false, compact = false }: {
  slug: string;
  admin?: boolean;
  compact?: boolean;
}) {
  const path = slug ? "?org=" + encodeURIComponent(slug) : "";
  const destinations = [
    { href: permissionsUrl(slug), title: "Choose permissions", Icon: ShieldCheck,
      detail: "Limit apps, tools, inputs and time for a specific connection." },
    { href: accountOrigin + (slug ? "/mcp-permissions/connections" + path : "/connect"), title: "Review or disconnect", Icon: Unplug,
      detail: "See your authorizations and disconnect an assistant." },
    { href: accountOrigin + "/mcp-keys/reads" + path, title: "Restrict a read key", Icon: BookKey,
      detail: "Pick exact reads for a client that needs a personal key." },
    { href: accountOrigin + "/mcp-keys", title: "Manage personal keys", Icon: KeyRound,
      detail: "Check expiration and revoke keys you no longer use." },
    ...(slug && admin ? [
      { href: accountOrigin + "/mcp-clients" + path, title: "Set client rules", Icon: UsersRound,
        detail: "Decide which clients the workspace accepts." },
      { href: accountOrigin + "/orgs/" + slug + "/audit?kind=mcp", title: "Review changes", Icon: CheckCheck,
        detail: "Inspect MCP activity and changes in your workspace audit log." },
    ] : []),
  ];
  return <section className={compact ? "connect-access condensed" : "connect-access"} aria-label="Account controls">
    <header>
      <LockKeyhole size={16} aria-hidden/>
      <h3>{compact ? "Manage access" : (slug ? "Access for " + slug : "Access in Accounts")}</h3>
    </header>
    {!compact && <p>Sign in to Accounts to see what a client can use. Select the intended workspace and connection before making a change.</p>}
    {destinations.slice(0, compact ? 2 : undefined).map(({ title, detail, href, Icon }) =>
      <a key={title} className="connect-link" href={href} referrerPolicy="no-referrer">
        <Icon size={17} aria-hidden/>
        <span>{title}{!compact && <small>{detail}</small>}</span>
        <ArrowUpRight size={15} aria-hidden/>
      </a>)}
  </section>;
}
