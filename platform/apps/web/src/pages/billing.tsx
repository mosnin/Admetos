import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowUpRight, ChevronRight, CreditCard, ReceiptText } from "lucide-react";
import OrbitBudgetDonut, { type Charge } from "../apollo/bencho/budget-donut";
import { SegmentedControl } from "../apollo/components/SegmentedControl";
import type { Wallet } from "../client/types";
import { PageHead } from "../components/data";
import { Load } from "../components/load";
import { Empty } from "../components/ui";
import { useResource } from "../lib/data";
import { money } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";

export function BillingPage() {
  const { viewer } = useShell();
  if (!viewer) return null;
  if (viewer.workspace.role === "member") return <>
    <PageHead title="Billing"/>
    <Empty title="Billing is managed by workspace admins" action={<Link to="/" className="orbit-button">Back to home</Link>}/>
  </>;
  return <WalletView/>;
}

const cash = (micros: number) => Math.abs(micros) > 0 && Math.abs(micros) < 5000
  ? (micros < 0 ? "−" : "") + "<$0.01" : money(micros, { cents: true });

function breakdown(w: Wallet, names: Map<string,string>): Charge[] {
  const rows = w.byAgent.filter(a => a.spendMicros > 0).map(a => ({
    id: a.agent.id, name: names.get(a.agent.id) || a.agent.name, amount: a.spendMicros,
  }));
  const unassigned = w.periodSpendMicros - rows.reduce((sum, a) => sum + a.amount, 0);
  if (unassigned < 0) return [];
  if (unassigned) rows.push({ id: "no-agent", name: "No agent listed", amount: unassigned });
  rows.sort((a,b) => b.amount - a.amount);
  if (rows.length <= 6) return rows;
  return [...rows.slice(0,5), {
    id: "others", name: "Other charges", amount: rows.slice(5).reduce((sum, a) => sum + a.amount, 0),
  }];
}

const labels = { charge: "Charge", refund: "Refund", topup: "Deposit" } as const;
function Ledger({ entries }: { entries: Wallet["ledger"] }) {
  const [kind, choose] = useState("all");
  const [query, find] = useState("");
  const needle = query.toLowerCase().trim();
  const visible = entries.filter(entry => (kind === "all" || entry.kind === kind)
    && [entry.memo, labels[entry.kind], entry.id, cash(entry.amountMicros)].some(v => v.toLowerCase().includes(needle)));
  return <section className="desk-surface wallet-entries">
    <header><h2>Recent entries</h2><span role="status">{visible.length} of {entries.length}</span></header>
    {entries.length ? <>
      <div className="wallet-filters">
        <input type="search" className="orbit-field" placeholder="Find a charge, amount or ID" value={query} onChange={e => find(e.target.value)} aria-label="Search entries"/>
        <SegmentedControl label="Transaction type" value={kind} onChange={choose} options={[
          { value: "all", label: "All" }, { value: "charge", label: "Charges" },
          { value: "refund", label: "Refunds" }, { value: "topup", label: "Deposits" },
        ]}/>
      </div>
      {visible.map(entry => <details key={entry.id}>
        <summary className="desk-item">
          <span>{entry.memo || labels[entry.kind]}<small>{labels[entry.kind]} · <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time></small></span>
          <strong className="cash" data-credit={entry.amountMicros > 0 || undefined}>{cash(entry.amountMicros)}</strong>
        </summary>
        <div><p>Entry ID</p><code>{entry.id}</code><p>Amount in USD</p>
          <strong>{(entry.amountMicros / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}</strong>
        </div>
      </details>)}
      {!visible.length && <p>No matching entries. <button type="button" className="orbit-link" onClick={() => { find(""); choose("all"); }}>Clear filters</button></p>}
    </> : <p>No recent entries.</p>}
  </section>;
}

function WalletView() {
  const { viewer, setup } = useShell();
  const wallet = useResource("wallet", c => c.wallet());
  const [params] = useSearchParams();
  if (!viewer || !setup) return null;
  const manage = accountsUrl(viewer.workspace, "billing", setup.issuer);
  const card = params.get("card");
  const selected = card && /^[A-Za-z0-9._~-]{1,128}$/.test(card);
  const cards = accountsUrl(viewer.workspace, "cards", setup.issuer) + (selected ? "#card-" + encodeURIComponent(card) : "");
  const names = new Map(setup.principals?.map(a => [a.id, a.name]));
  return <>
    <PageHead title="Billing" actions={<>
      {setup.services?.cards && <a className="orbit-button" data-size="sm" data-variant="outline" href={cards}><CreditCard/> {selected ? "Open card" : "Cards"}</a>}
      {setup.services?.wallet && <a className="orbit-button" data-size="sm" href={manage}>Wallet<ArrowUpRight/></a>}
    </>}/>
    <div className="panel-scroll">
      <div className="page">
        <div className="view-title"><h1>Wallet</h1><p>{viewer.workspace.name} · All amounts in USD</p></div>
        {selected && <div className="review-focus">
          <CreditCard size={30}/>
          <div><h2>Payment card</h2><p>{setup.services?.cards ? "Review this card and its spending limits in Accounts." : "The card vault is unavailable here."}</p></div>
          {setup.services?.cards && <a className="orbit-button" href={cards}>Review card<ArrowUpRight/></a>}
        </div>}
        <Load r={wallet} rows={5}>{w => {
          const charges = breakdown(w, names);
          return <>
            <section className="wallet-total">
              <div><p>Balance</p><strong>{cash(w.balanceMicros)}</strong></div>
              <div><p>Charges in recent entries</p><strong>{cash(w.periodSpendMicros)}</strong></div>
            </section>
            <div className="wallet-columns">
              <Ledger entries={w.ledger}/>
              <div className="wallet-aside">
                {charges.length > 0 && <div className="wallet-breakdown">
                  <OrbitBudgetDonut charges={charges}/>
                  <p>Based on charges in the latest ledger page. Select a slice to see its amount.</p>
                </div>}
                <section className="desk-surface">
                  <header><h2>Budget limits</h2></header>
                  {w.budgets.length ? w.budgets.map(b =>
                    <div className="budget-line" key={b.id}>
                      <strong>{b.scope}</strong>
                      <small>{cash(b.usedMicros)} used of {cash(b.limitMicros)} · {b.period}</small>
                      {b.limitMicros > 0 && <progress aria-label={b.scope} value={Math.min(b.usedMicros, b.limitMicros)} max={b.limitMicros}/>}
                      {b.usedMicros >= b.limitMicros && <span>{b.usedMicros > b.limitMicros ? cash(b.usedMicros - b.limitMicros) + " over limit" : "At limit"}</span>}
                    </div>) : <p>No budget limits in this wallet view.</p>}
                  <Link to="/mcp?view=tasks&task=payment-review" className="desk-item"><ReceiptText/>
                    <span>Check a payment against budgets<small>Plan a review without moving money</small></span><ChevronRight/></Link>
                  {setup.services?.wallet && <a className="desk-item" href={manage}><span>Review wallet in Accounts</span><ArrowUpRight/></a>}
                </section>
              </div>
            </div>
          </>;
        }}</Load>
      </div>
    </div>
  </>;
}
