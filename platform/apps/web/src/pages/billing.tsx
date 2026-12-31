// Screen: an owner asks "what are my agents spending, and can they overspend?". Primary: add funds (Accounts).
// The balance and the period's spend come first, then who spent it, the limits nobody can pass, the cards
// agents may pay with, and the ledger as a table. Top-ups and cards are changed in the Accounts console.
import { useMemo, useState } from "react";
import { Link } from "react-router";
import type { Card, Wallet } from "../client/types";
import { Orb } from "../components/agent";
import { Billing as Receipt, Cards as CardIcon, Gauge, Wallet as WalletIcon } from "../components/icons";
import { type Column, DataTable, Facts, PageHead, RowMenu, SearchField, Section, StatTile, TableFoot, TickMeter, useListing } from "../components/data";
import { SpendRing } from "../components/spend-ring";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { Badge, buttonCls, Empty, Segmented } from "../components/ui";
import { useResource } from "../lib/data";
import { dollars, money, now, stamp } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";
import { EmptyNote } from "../components/page";
import { Sheet } from "../components/sheet";

type Entry = Wallet["ledger"][number];
type Budget = Wallet["budgets"][number];
const since = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const per = (b: Budget) => (b.period === "total" ? "in total" : `a ${b.period}`);

/** The line under the title: what is left, what went out, and any limit that is used up. */
/** A wallet nobody has used: the empty state speaks, the header stays quiet. */
const unused = (w: Wallet) => !w.ledger.length && !w.budgets.length && !w.balanceMicros;

export function billingSummary(w: Wallet): string {
  const out = w.budgets.filter((b) => b.usedMicros >= b.limitMicros);
  return [`${money(w.balanceMicros)} left`, `${money(w.periodSpendMicros)} spent since ${since(w.periodStart)}`, out.length ? `${out.length} ${out.length === 1 ? "budget is" : "budgets are"} used up` : null].filter(Boolean).join(" · ");
}

export function BillingPage() {
  const { viewer } = useShell();
  const wallet = useResource("wallet", (c) => c.wallet());
  const consoleHref = viewer ? accountsUrl(viewer.workspace, "billing") : "#";
  const cardsHref = viewer ? accountsUrl(viewer.workspace, "cards") : "#";
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead
          title="Billing"
          sub={wallet.status === "ready" && !unused(wallet.data) ? billingSummary(wallet.data) : " "}
          actions={
            wallet.status === "ready" && unused(wallet.data) ? null : (
              <a href={consoleHref} className={buttonCls("primary", "sm")}>
                Open wallet
              </a>
            )
          }
        />
        <div className="billing-entries">
          <a className={buttonCls("secondary","sm")} href={cardsHref}><CardIcon size={16}/>Manage cards and grants</a>
          <span>Review payment methods and agent spending permissions.</span>
        </div>
        <Load r={wallet} rows={8}>
          {(w) =>
            unused(w) ? (
              <Empty
                title="Nothing spent yet"
                action={
                  <a href={consoleHref} className={buttonCls("primary")}>
                    Open wallet
                  </a>
                }>Review the balance and spending limits in your workspace wallet.</Empty>
            ) : (
              <>
                <Kpis w={w} />
                <div className="two">
                  <ByAgent w={w} />
                  <Budgets w={w} href={consoleHref} />
                </div>

                <Ledger w={w} />
              </>
            )
          }
        </Load>
      </div>
    </div>
  );
}

function Kpis({ w }: { w: Wallet }) {
  const days = Math.max(1, (now() - Date.parse(w.periodStart)) / 86_400_000);
  const perDay = w.periodSpendMicros / days;
  const lasts = perDay > 0 ? Math.floor(w.balanceMicros / perDay) : null;
  const out = w.budgets.filter((b) => b.usedMicros >= b.limitMicros);
  const near = w.budgets.filter((b) => b.usedMicros < b.limitMicros && b.usedMicros >= b.limitMicros * 0.8);
  return (
    <div className="kpis">
      <StatTile icon={WalletIcon} label="Balance" value={<LiveNumber value={dollars(w.balanceMicros)} format={{ style: "currency", currency: "USD" }} />} foot={lasts === null ? "Nothing spent yet" : `About ${lasts} ${lasts === 1 ? "day" : "days"} at this rate`} tone={lasts !== null && lasts < 7 ? "danger" : undefined} />
      <StatTile
        icon={Receipt}
        label={`Spent since ${since(w.periodStart)}`}
        value={<LiveNumber value={dollars(w.periodSpendMicros)} format={{ style: "currency", currency: "USD" }} />}
        foot={`${money(perDay)} a day on average`}
      />
      <StatTile
        icon={Gauge}
        label="Budgets used up"
        tone={out.length ? "danger" : undefined}
        value={
          <>
            <LiveNumber value={out.length} />
            {w.budgets.length ? <span className="st-of"> of {w.budgets.length}</span> : null}
          </>
        }
        foot={out.length ? out.map((b) => b.scope).join(", ") : near.length ? `${near.length} past 80%` : w.budgets.length ? "All within limits" : "None set"}
      />
    </div>
  );
}

function ByAgent({ w }: { w: Wallet }) {
  const ranked = [...w.byAgent].sort((a, b) => b.spendMicros - a.spendMicros);
  const total = ranked.reduce((sum, row) => sum + Math.max(0,row.spendMicros), 0);
  return (
    <Section title="By agent" meta={`Since ${since(w.periodStart)} · ${ranked.length} ${ranked.length === 1 ? "agent" : "agents"}`} flush>
      {ranked.length ? (
        <>
        <SpendRing rows={ranked}/>
        <ul className="spend">
          {ranked.map((s) => (
            <li key={s.agent.id}>
              <Link to={`/agents/${encodeURIComponent(s.agent.id)}`} className="spend-r">
                <Orb agent={{ id: s.agent.id }} size={24} />
                <span className="min-w-0">
                  <span className="cell-t" title={s.agent.name}>{s.agent.name}</span>
                  <span className="cell-s tabular">{total > 0 ? Math.round(s.spendMicros * 100 / total) + "% of agent spend" : "No spend"}</span>
                </span>
                <span className="spend-v tabular">{money(s.spendMicros)}</span>
              </Link>
            </li>
          ))}
        </ul>
        </>
      ) : (
        <EmptyNote>No agent has spent anything this period.</EmptyNote>
      )}
    </Section>
  );
}

function Budgets({ w, href }: { w: Wallet; href: string }) {
  const sorted = [...w.budgets].sort((a, b) => b.usedMicros / b.limitMicros - a.usedMicros / a.limitMicros);
  return (
    <Section
      title="Budgets"
      meta="Current usage"
      actions={
        <a href={href} className={buttonCls("ghost", "sm")}>
          Change
        </a>
      }
      flush
    >
      {sorted.length ? (
        <ul className="list">
          {sorted.map((b) => {
            const share = b.usedMicros / b.limitMicros;
            return (
              <li key={b.id} className="list-r">
                <span className="min-w-0 flex-1">
                  <span className="cell-t" title={b.scope}>{b.scope}</span>
                  <span className="cell-s tabular">
                    {money(b.usedMicros)} of {money(b.limitMicros)} {per(b)}
                  </span>
                </span>
                <TickMeter value={b.usedMicros} max={b.limitMicros} ticks={14} label={`${Math.round(share * 100)}% used`} tone={share >= 0.8 ? "warning" : "ink"} />
                {share >= 1 ? <Badge tone="danger">Used up</Badge> : <span className="t-meta tabular w-10 text-right text-muted-foreground">{Math.round(share * 100)}%</span>}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyNote>No budgets. Set one so agents stop before they overspend.</EmptyNote>
      )}
    </Section>
  );
}

type Tab = "all" | Entry["kind"];
const TABS: Record<Tab, (e: Entry) => boolean> = { all: () => true, charge: (e) => e.kind === "charge", topup: (e) => e.kind === "topup", refund: (e) => e.kind === "refund" };
const TAB_LABEL: Record<Tab, string> = { all: "All", charge: "Charges", topup: "Added", refund: "Refunds" };
const signed = (e: Entry) => `${e.amountMicros < 0 ? "-" : "+"}${money(Math.abs(e.amountMicros))}`;

function Ledger({ w }: { w: Wallet }) {
  const [open, setOpen] = useState<Entry | null>(null);
  const l = useListing(w.ledger, { tabs: TABS, initial: "all" as Tab, text: (e) => e.memo, size: 12 });
  const net = useMemo(() => l.rows.reduce((n, e) => n + e.amountMicros, 0), [l.rows]);
  const columns: Column<Entry>[] = [
    {
      key: "memo",
      header: "Entry",
      width: "58%",
      phone: "title",
      cell: (e) => (
        <button type="button" className="w-full min-w-0 text-left" onClick={() => setOpen(e)}>
          <span className="cell-t">{e.memo}</span>
          <span className="cell-s">{e.kind === "charge" ? "Charge" : e.kind === "topup" ? "Added" : "Refund"}</span>
        </button>
      ),
    },
    { key: "when", header: "When", width: "18%", phone: "meta", cell: (e) => <span className="tabular text-muted-foreground">{stamp(e.at)}</span> },
    { key: "amount", header: "Amount", width: "16%", align: "end", strong: true, phone: "end", cell: (e) => <span className={e.amountMicros > 0 ? "text-success" : ""}>{signed(e)}</span> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (e) => (
        <RowMenu
          label={`Actions for ${e.memo}`}
          items={[
            { label: "Details", onSelect: () => setOpen(e) },
            { label: "Copy entry id", onSelect: () => void navigator.clipboard?.writeText(e.id) },
          ]}
        />
      ),
    },
  ];
  return (
    <Section title="Ledger" meta={`Newest first · showing ${l.shown.length} of ${l.rows.length}`} flush>
      <div className="tbar">
        <Segmented label="Ledger by kind" value={l.tab} onChange={l.setTab} options={(Object.keys(TABS) as Tab[]).map((t) => ({ value: t, label: TAB_LABEL[t], count: l.count(t) }))} />
        <div className="tbar-r">
          <SearchField label="Search the ledger" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
        </div>
      </div>
      {l.shown.length ? <DataTable label="Ledger" columns={columns} rows={l.shown} rowKey={(e) => e.id} lead={0} /> : <EmptyNote>{l.q ? `Nothing in the ledger matches “${l.q}”.` : "Nothing charged yet."}</EmptyNote>}
      <TableFoot shown={l.shown.length} total={l.rows.length} note={`${net < 0 ? "-" : "+"}${money(Math.abs(net))} across these`} page={l.page} pages={l.pages} onPage={l.setPage} />
      <Sheet open={open !== null} onClose={() => setOpen(null)} title={open ? (open.kind === "charge" ? "Charge" : open.kind === "topup" ? "Funds added" : "Refund") : "Entry"}>
        {open ? (
          <>
            <p className="px-5 pt-4 pb-1 text-[15px]">{open.memo}</p>
            <Facts
              rows={[
                ["Amount", <span key="a" className="tabular font-[560]">{signed(open)}</span>],
                ["When", stamp(open.at)],
                ["Id", <code key="i" className="t-meta text-muted-foreground">{open.id}</code>],
              ]}
            />
          </>
        ) : null}
      </Sheet>
    </Section>
  );
}
