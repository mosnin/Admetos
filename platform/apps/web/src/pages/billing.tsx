import { ArrowUpRight, CreditCard } from "lucide-react";
import { PageHead } from "../components/data";
import { Load } from "../components/load";
import { Empty } from "../components/ui";
import { useResource } from "../lib/data";
import { money } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";
import { Link } from "react-router";

export function BillingPage() {
  const { viewer } = useShell();
  if (!viewer) return null;
  if (viewer.workspace.role === "member") return <>
    <PageHead title="Billing"/>
    <Empty title="Billing is managed by workspace admins" action={<Link to="/" className="orbit-button">Back to home</Link>}/>
  </>;
  return <WalletView/>;
}
function WalletView() {
  const { viewer, setup } = useShell();
  const wallet = useResource("wallet", c => c.wallet());
  if (!viewer || !setup) return null;
  const manage = accountsUrl(viewer.workspace, "billing", setup.issuer);
  const cards = accountsUrl(viewer.workspace, "cards", setup.issuer);
  return <>
    <PageHead title="Billing" actions={<>
      {setup.services?.cards && <a className="orbit-button" data-size="sm" data-variant="outline" href={cards}><CreditCard/> Cards</a>}
      {setup.services?.wallet && <a className="orbit-button" data-size="sm" href={manage}>Wallet<ArrowUpRight/></a>}
    </>}/>
    <div className="panel-scroll">
      <div className="page">
        <div className="view-title"><h1>Wallet</h1><p>{viewer.workspace.name} · All amounts in USD</p></div>
        <Load r={wallet} rows={5}>{w => <>
          <section className="wallet-total">
            <div><p>Balance</p><strong>{money(w.balanceMicros, { cents: true })}</strong></div>
            <div><p>Charges in recent entries</p><strong>{money(w.periodSpendMicros, { cents: true })}</strong></div>
          </section>
          <div className="desk-sections">
            <section className="desk-surface">
              <header><h2>Recent entries</h2><span>Up to 20</span></header>
              {w.ledger.length ? w.ledger.map(entry =>
                <div className="desk-item" key={entry.id}>
                  <span>{entry.memo || entry.kind}<small>{entry.kind} · <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time></small></span>
                  <strong className="cash">{money(entry.amountMicros, { cents: true })}</strong>
                </div>) : <p>No recent entries.</p>}
            </section>
            <section className="desk-surface">
              <header><h2>Budget limits</h2></header>
              {w.budgets.length ? w.budgets.map(b =>
                <div className="budget-line" key={b.id}>
                  <strong>{b.scope}</strong>
                  <small>{money(b.usedMicros, { cents: true })} used of {money(b.limitMicros, { cents: true })} · {b.period}</small>
                  {b.limitMicros > 0 && <progress aria-label={b.scope} value={Math.min(b.usedMicros, b.limitMicros)} max={b.limitMicros}/>}
                  {b.usedMicros >= b.limitMicros && <span>At limit</span>}
                </div>) : <p>No budget limits in this wallet view.</p>}
              {setup.services?.wallet && <a className="desk-item" href={manage}><span>Review wallet in Accounts</span><ArrowUpRight/></a>}
            </section>
          </div>
        </>}</Load>
      </div>
    </div>
  </>;
}
