// Screen: an owner asks "what are my agents spending, and can they overspend?". Primary: add funds (Accounts).
// Behind a disclosure: the ledger folds; wallet top-up and cards live in the Accounts billing console.
// Adapted from yoji (Apache-2.0): grouped list with sticky group headers.
import { Orb } from "../components/agent";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { EmptyLine, Figure, Group, Pill, Row, ViewHeader } from "../components/ui";
import { useResource } from "../lib/data";
import { dollars, money, short } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";

/** A budget meter: a bar for the share used, with the words beside it (never colour alone). */
export function Meter({ used, limit }: { used: number; limit: number }) {
  const share = limit > 0 ? Math.min(1, used / limit) : 0;
  const tone = share >= 1 ? "bg-destructive" : share >= 0.8 ? "bg-warning" : "bg-foreground/70";
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted max-sm:w-12" role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used} aria-label="Used">
        <span className={`block h-full rounded-full ${tone}`} style={{ width: `${share * 100}%` }} />
      </span>
      <span className="t-meta tabular w-24 text-right text-muted-foreground">
        {money(used)} of {money(limit)}
      </span>
    </span>
  );
}

export function BillingPage() {
  const { openNav, viewer } = useShell();
  const wallet = useResource("wallet", (c) => c.wallet());
  const cards = useResource("cards", (c) => c.cards());
  const consoleHref = viewer ? accountsUrl(viewer.workspace, "billing") : undefined;
  const cardsHref = viewer ? accountsUrl(viewer.workspace, "cards") : undefined;
  const top = (
    <a href={consoleHref} className="press hit inline-flex h-7 items-center rounded-full bg-primary px-2.5 text-[0.78125rem] font-medium text-primary-foreground">
      Add funds
    </a>
  );
  return (
    <>
      <ViewHeader title="Billing" sub="What agents spend, and the limits they cannot pass" onMenu={openNav} actions={top} />
      <div className="panel-scroll">
        <Load r={wallet}>
          {(w) => (
            <>
              <div className="grid grid-cols-2 border-b border-border md:grid-cols-3">
                <Figure label="Balance">
                  <LiveNumber value={dollars(w.balanceMicros)} format={{ style: "currency", currency: "USD" }} />
                </Figure>
                <Figure label="Spent this period" hint={`Since ${short(w.periodStart)}`}>
                  <LiveNumber value={dollars(w.periodSpendMicros)} format={{ style: "currency", currency: "USD" }} />
                </Figure>
                <Figure label="Budgets" hint={w.budgets.some((b) => b.usedMicros >= b.limitMicros) ? "One is used up" : undefined}>
                  <LiveNumber value={w.budgets.length} />
                </Figure>
              </div>
              <div className="tl">
                <Group title="By agent" count={w.byAgent.length}>
                  {w.byAgent.length ? (
                    [...w.byAgent].sort((a, b) => b.spendMicros - a.spendMicros).map((s) => <Row key={s.agent.id} href={`/agents/${s.agent.id}`} lead={<Orb agent={{ id: s.agent.id }} />} title={s.agent.name} end={<span className="tabular text-[0.8125rem]">{money(s.spendMicros)}</span>} />)
                  ) : (
                    <EmptyLine>No agent has spent anything this period.</EmptyLine>
                  )}
                </Group>
                <Group title="Budgets" count={w.budgets.length} actions={<a href={consoleHref} className="press grid h-6 place-items-center rounded-lg px-2 text-[0.75rem] text-muted-foreground hover:bg-[var(--section)]">Change</a>}>
                  {w.budgets.length ? (
                    w.budgets.map((b) => <Row key={b.id} title={b.scope} sub={b.period === "total" ? "In total" : `Per ${b.period}`} end={<Meter used={b.usedMicros} limit={b.limitMicros} />} />)
                  ) : (
                    <Row href={consoleHref} title="Set a budget" sub="A limit per day, week or month that agents cannot pass" />
                  )}
                </Group>
                <Group title="Cards" count={cards.status === "ready" ? cards.data.length : undefined} actions={<a href={cardsHref} className="press grid h-6 place-items-center rounded-lg px-2 text-[0.75rem] text-muted-foreground hover:bg-[var(--section)]">Manage</a>}>
                  {cards.status === "ready" ? (
                    cards.data.length ? (
                      cards.data.map((c) => (
                        <Row
                          key={c.id}
                          href={cardsHref}
                          title={`${c.brand} ending ${c.last4}`}
                          sub={c.grants.length ? `${c.grants.map((g) => g.agent.name).join(", ")} may pay with it` : "No agent may pay with it"}
                          end={<span className="t-meta text-faint">{c.expires}</span>}
                        />
                      ))
                    ) : (
                      <EmptyLine>No cards. Agents pay from the balance.</EmptyLine>
                    )
                  ) : cards.status === "error" ? (
                    <EmptyLine>{cards.error.code === "pending" ? "Cards are managed in Accounts for now." : "Cards could not load."}</EmptyLine>
                  ) : (
                    <EmptyLine>Loading cards</EmptyLine>
                  )}
                </Group>
                <Group title="Recent" count={w.ledger.length} defaultOpen={false}>
                  {w.ledger.length ? (
                    w.ledger.map((l) => (
                      <Row
                        key={l.id}
                        title={l.memo}
                        end={
                          <>
                            {l.kind !== "charge" ? <Pill>{l.kind === "topup" ? "Added" : "Refund"}</Pill> : null}
                            <span className={`tabular w-20 text-right text-[0.8125rem] ${l.kind === "charge" ? "" : "text-success"}`}>
                              {l.kind === "charge" ? "-" : "+"}
                              {money(Math.abs(l.amountMicros), { cents: true })}
                            </span>
                            <span className="t-meta tabular w-10 text-right text-faint">{short(l.at)}</span>
                          </>
                        }
                      />
                    ))
                  ) : (
                    <EmptyLine>Nothing charged yet.</EmptyLine>
                  )}
                </Group>
              </div>
            </>
          )}
        </Load>
      </div>
    </>
  );
}
