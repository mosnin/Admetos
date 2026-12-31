// Daily history adapted from Apollo's Bencho Stacked Bars.
// Copyright 2026 Lorenzo Cabra. MIT, see ../../licenses/Bencho-MIT.txt.
import {useState, type CSSProperties} from "react";
import { date, money, series } from "./model";

export function History({data, compare, select, chosen, metric}: {
  data: ReturnType<typeof series>;
  compare: boolean;
  select: (key: string) => void;
  chosen: string;
  metric: string;
}) {
  const amount = (n:number) => metric === "Spend" ? money(n) : n.toLocaleString("en-US");
  const [hover, scrub] = useState<number | null>(null);
  const [focus, move] = useState(-1);
  const selected = data.findIndex(p => p.key === chosen);
  const max = Math.max(1, ...data.flatMap(d => compare ? [d.count, d.previous] : [d.count]));
  const at = hover ?? selected;
  const picked = data[at];
  const active = focus >= 0 && focus < data.length ? focus : selected >= 0 ? selected : data.length - 1;
  const boundary = (i:number) => Math.max(0,Math.min(data.length-1,i));
  const unit = (n:number) => Math.min(100, 100*n/max) + "%";
  return (
    <div data-orbit-bencho="stacked-bars" className="stb" data-compare={compare}>
      <div className="stb-head" aria-hidden="true">
        <span>{picked ? date(picked.key) + " · " + amount(picked.count) : metric + " by day"}</span>
        {compare && <span>{picked ? date(picked.prior) + " · " + amount(picked.previous) : "Previous period"}</span>}
      </div>
      <div className="stb-plot" role="group" aria-label={metric + " by day, UTC. Choose a day to filter."}
        onPointerLeave={() => scrub(null)}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) scrub(null); }}
        onKeyDown={e => {
          if (e.key === "Escape") {select(""); scrub(null); return;}
          const next = e.key === "Home" ? 0 : e.key === "End" ? data.length-1 :
            e.key === "ArrowRight" || e.key === "ArrowUp" ? boundary(active+1) :
            e.key === "ArrowLeft" || e.key === "ArrowDown" ? boundary(active-1) : null;
          if (next === null) return;
          e.preventDefault();
          e.currentTarget.querySelectorAll("button")[next]?.focus();
        }}>
        {data.map((p,i) => (
          <button key={p.key} type="button" tabIndex={active === i ? 0 : -1}
            aria-label={date(p.key)+", "+amount(p.count)+" "+metric+(compare?", previous "+amount(p.previous):"")}
            aria-pressed={selected === i}
            onFocus={() => {scrub(i); move(i);}}
            onPointerEnter={() => scrub(i)}
            onClick={() => select(selected === i ? "" : p.key)}
            data-scrub={at === i || undefined}
            style={{"--stb-i": i, "--stb-value":unit(p.count), "--stb-prior":unit(p.previous)} as CSSProperties}>
            <span><i data-zero={!p.count}/></span>
            {compare && <span><i data-zero={!p.previous}/></span>}
          </button>
        ))}
      </div>
      <div className="stb-axis" aria-hidden="true">
        {[...new Set([0,Math.floor(data.length/2),data.length-1])].map(i => data[i] && <span key={i}>{date(data[i].key)}</span>)}
      </div>
    </div>
  );
}
