import { useRef } from "react";
import { TrendChart } from "../../apps/web/.apollo/build/trend";
import { date, money, type series } from "./model";

export function History({ data, compare, select, chosen, metric }: {
  data: ReturnType<typeof series>;
  compare: boolean;
  select: (key: string) => void;
  chosen: string;
  metric: string;
}) {
  const amount = (n: number) => metric === "Spend" ? money(n) : n.toLocaleString();
  const start = useRef<[number, number] | null>(null);
  const index = data.findIndex(r => r.key === chosen);
  const current = data[index];
  const label = metric + " by day, UTC";
  const choose = (i: number) => select(data[Math.max(0, Math.min(data.length - 1, i))]?.key ?? "");
  return (
    <div className="plot"
      tabIndex={0}
      role="slider"
      aria-label={label}
      aria-valuemin={1}
      aria-valuemax={data.length}
      aria-valuenow={index < 0 ? data.length : index + 1}
      aria-valuetext={current ? date(current.key) + ", " + amount(current.count) : "All dates. Use arrow keys to choose a day."}
      onKeyDown={e => {
        switch (e.key) {
          case "Escape": select(""); break;
          case "Home": choose(0); break;
          case "End": choose(data.length - 1); break;
          case "ArrowRight": case "ArrowUp": choose(index + 1); break;
          case "ArrowLeft": case "ArrowDown": choose(index < 0 ? data.length - 1 : index - 1); break;
          default: return;
        }
        e.preventDefault();
      }}
      onPointerDownCapture={e => { start.current = [e.clientX, e.clientY]; }}
      onPointerCancel={() => { start.current = null; }}
      onPointerUpCapture={e => {
        const origin = start.current;
        start.current = null;
        if (!origin || Math.hypot(e.clientX - origin[0], e.clientY - origin[1]) > 10) return;
        // Keep a click selected in the activity list after hover has ended.
        const { left, width } = e.currentTarget.getBoundingClientRect();
        const i = Math.round((e.clientX - left - 22) / Math.max(1, width - 46) * (data.length - 1));
        if (i === index) select("");
        else choose(i);
      }}
    >
      <TrendChart
        label={label}
        labels={data.map(r => date(r.key))}
        tooltipLabels={data.map(r => compare ? date(r.key) + " vs " + date(r.prior) : date(r.key))}
        series={[
          { label: metric, color: "var(--primary)", values: data.map(r => r.count) },
          ...(compare ? [{ label: "Previous", color: "var(--muted-foreground)", values: data.map(r => r.previous), previous: true }] : []),
        ]}
        variant={compare ? "line" : "area"}
        height={224}
        axis="x"
        index={index < 0 ? null : index}
        format={amount}
      />
    </div>
  );
}
