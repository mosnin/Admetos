import { RowAction } from "../components/actions";
// Screen: an owner asks "what are my agents spending, and can they overspend?". Primary: add funds (Accounts).
// The balance and the period's spend come first, then who spent it, the limits nobody can pass, the cards
// agents may pay with, and the ledger as a table. Top-ups and cards are changed in the Accounts console.
import { useMemo, useState } from "react";
import { Link } from "react-router";
import type { Card, Wallet } from "../client/types";
import { Orb } from "../components/agent";
import { Billing as Receipt, Cards as CardIcon, Gauge, Wallet as WalletIcon } from "../components/icons";
import { type Column, DataTable, Facts, PageHead, RowMenu, SearchField, Section, Sparkbars, StatTile, TableFoot, TickMeter, useListing } from "../components/data";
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
  const cards = useResource("cards", (c) => c.cards());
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
                Add funds
              </a>
            )
          }
        />
        <Load r={wallet} rows={8}>
          {(w) =>
            unused(w) ? (
              <Empty
                title="Nothing spent yet"
                action={
                  <a href={consoleHref} className={buttonCls("primary")}>
                    Add funds
                  </a>
                }>Add funds and set a budget. Agents pay from the balance and can never pass a limit you set.</Empty>
            ) : (
              <>
                <Kpis w={w} cards={cards.data ?? null} />
                <div className="two">
                  <ByAgent w={w} />
                  <Budgets w={w} href={consoleHref} />
                </div>
                <Cards r={cards} href={cardsHref} />
                <Ledger w={w} />
              </>
            )
          }
        </Load>
      </div>
    </div>
  );
}

function Kpis({ w, cards }: { w: Wallet; cards: Card[] | null }) {
  const days = Math.max(1, (now() - Date.parse(w.periodStart)) / 86_400_000);
  const perDay = w.periodSpendMicros / days;
  const lasts = perDay > 0 ? Math.floor(w.balanceMicros / perDay) : null;
  const out = w.budgets.filter((b) => b.usedMicros >= b.limitMicros);
  const near = w.budgets.filter((b) => b.usedMicros < b.limitMicros && b.usedMicros >= b.limitMicros * 0.8);
  const daily = Array.from({ length: 7 }, (_, i) => {
    const end = now() - (6 - i) * 86_400_000;
    return w.ledger.filter((e) => e.kind === "charge" && Date.parse(e.at) <= end && Date.parse(e.at) > end - 86_400_000).reduce((n, e) => n - e.amountMicros, 0);
  });
  const top = Math.max(1, ...daily);
  const payers = new Set((cards ?? []).flatMap((c) => c.grants.map((g) => g.agent.id))).size;
  return (
    <div className="kpis">
      <StatTile icon={WalletIcon} label="Balance" value={<LiveNumber value={dollars(w.balanceMicros)} format={{ style: "currency", currency: "USD" }} />} foot={lasts === null ? "Nothing spent yet" : `About ${lasts} ${lasts === 1 ? "day" : "days"} at this rate`} tone={lasts !== null && lasts < 7 ? "danger" : undefined} />
      <StatTile
        icon={Receipt}
        label={`Spent since ${since(w.periodStart)}`}
        value={<LiveNumber value={dollars(w.periodSpendMicros)} format={{ style: "currency", currency: "USD" }} />}
        meter={<Sparkbars values={daily.map((d) => d / top)} label={`Spend per day: ${daily.map((d) => money(d)).join(", ")}`} />}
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
      <StatTile icon={CardIcon} label="Cards" value={cards ? <LiveNumber value={cards.length} /> : "None"} foot={cards ? (payers ? `${payers} ${payers === 1 ? "agent" : "agents"} may pay with one` : "No agent may pay with a card") : "Managed in Accounts"} />
    </div>
  );
}

function ByAgent({ w }: { w: Wallet }) {
  const ranked = [...w.byAgent].sort((a, b) => b.spendMicros - a.spendMicros);
  const top = Math.max(1, ...ranked.map((a) => a.spendMicros));
  return (
    <Section title="By agent" meta={`Since ${since(w.periodStart)} · ${ranked.length} ${ranked.length === 1 ? "agent" : "agents"}`} flush>
      {ranked.length ? (
        <ul className="spend">
          {ranked.map((s) => (
            <li key={s.agent.id}>
              <Link to={`/agents/${s.agent.id}`} className="spend-r">
                <Orb agent={{ id: s.agent.id }} size={24} />
                <span className="min-w-0">
                  <span className="cell-t">{s.agent.name}</span>
                  <span className="cell-s tabular">{Math.round((s.spendMicros / Math.max(1, w.periodSpendMicros)) * 100)}% of the spend</span>
                </span>
                <span className="spend-m">
                  <TickMeter value={s.spendMicros} max={top} ticks={16} label={`${Math.round((s.spendMicros / Math.max(1, w.periodSpendMicros)) * 100)}% of the spend`} tone="ink" />
                </span>
                <span className="spend-v tabular">{money(s.spendMicros)}</span>
              </Link>
            </li>
          ))}
        </ul>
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
      meta="Limits agents cannot pass"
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
                  <span className="cell-t">{b.scope}</span>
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

function Cards({ r, href }: { r: ReturnType<typeof useResource<Card[]>>; href: string }) {
  return (
    <Section
      title="Cards agents may pay with"
      meta={r.status === "ready" ? `${r.data.length} ${r.data.length === 1 ? "card" : "cards"}` : undefined}
      actions={
        <a href={href} className={buttonCls("ghost", "sm")}>
          Manage cards
        </a>
      }
      flush
    >
      {r.status === "ready" ? (
        r.data.length ? (
          <ul className="list">
            {r.data.map((c) => (
              <li key={c.id}>
                <div className="list-r">
                  <span className="card-chip rounded-lg tabular" aria-hidden>
                    {c.last4}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="cell-t">
                      {c.brand} ending {c.last4}
                    </span>
                    <span className="cell-s">Expires {c.expires}</span>
                  </span>
                  {c.grants.length ? null : <span className="t-meta text-faint">No agent may pay with it</span>}
                </div>
                {c.grants.map((g) => (
                  <div key={g.agent.id} className="list-r" data-sub="">
                    <Orb agent={{ id: g.agent.id }} size={20} />
                    <span className="min-w-0 flex-1">
                      <span className="cell-t">{g.agent.name}</span>
                      <span className="cell-s tabular">
                        Up to {money(g.perPaymentMicros, { cents: false })} a payment, {money(g.perPeriodMicros, { cents: false })} a {g.period}
                      </span>
                    </span>
                    <TickMeter value={g.usedMicros} max={g.perPeriodMicros} ticks={12} label={`${money(g.usedMicros)} of ${money(g.perPeriodMicros)} used`} tone={g.usedMicros >= g.perPeriodMicros * 0.8 ? "warning" : "ink"} />
                    <span className="t-meta tabular w-16 text-right text-muted-foreground">{money(g.usedMicros)}</span>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyNote>No cards. Agents pay from the balance.</EmptyNote>
        )
      ) : r.status === "error" ? (
        <EmptyNote>{r.error.code === "pending" ? "Cards are managed in Accounts for now." : "Cards did not load."}</EmptyNote>
      ) : (
        <EmptyNote>Loading cards</EmptyNote>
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
        <RowAction type="button" className="w-full min-w-0 text-left" onClick={() => setOpen(e)}>
          <span className="cell-t">{e.memo}</span>
          <span className="cell-s">{e.kind === "charge" ? "Charge" : e.kind === "topup" ? "Added" : "Refund"}</span>
        </RowAction>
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
