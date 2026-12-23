import { useRef, useState, useEffect } from "react";
import { AreaChart, Area } from "@/components/charts/area-chart";
import { Grid } from "@/components/charts/grid";
import { XAxis } from "@/components/charts/x-axis";
import { ChartTooltip } from "@/components/charts/tooltip";
import { ChartShaderReveal } from "@/components/charts/shader-reveal";
import { LineChart } from "@/components/charts/line-chart";
import { ParticleLine } from "@/components/charts/particle-line";
import { date, money, series } from "./model";
const margin = { top: 21, right: 22, bottom: 36, left: 22 };
const style = { height: "100%", aspectRatio: "auto" };
const palette = (name: string) =>
  [1, 2, 3, 4].map((i) =>
    getComputedStyle(document.documentElement)
      .getPropertyValue("--chart-" + name + "-" + i)
      .trim(),
  );
export function History({
  data,
  compare,
  select,
  chosen,
  metric,
}: {
  data: ReturnType<typeof series>;
  compare: boolean;
  select: (key: string) => void;
  chosen: string;
  metric: string;
}) {
  const amount = (n: number) => (metric === "Spend" ? money(n) : n);
  const ref = useRef<HTMLDivElement>(null),
    start = useRef<number[]>([]);
  const [width, resize] = useState(innerWidth);
  useEffect(() => {
    const o = new ResizeObserver(([s]) => resize(s.contentRect.width));
    o.observe(ref.current!);
    return () => o.disconnect();
  }, []);
  const reduced = matchMedia("(prefers-reduced-motion:reduce)").matches;
  const gold = palette("gold"),
    silver = palette("silver");
  const axis = {
    labels: data.map((r) => date(r.key)),
    numTicks: Math.min(data.length, width < 520 ? 4 : 7),
  };
  const layout = { data, margin, style, animationDuration: reduced ? 0 : 1100 };
  const index = data.findIndex((r) => r.key === chosen);
  const current = data[index];
  return (
    <div
      ref={ref}
      className="plot"
      tabIndex={0}
      role="slider"
      aria-label={metric + " by day, UTC"}
      aria-valuemin={1}
      aria-valuemax={data.length}
      aria-valuenow={index < 0 ? data.length : index + 1}
      aria-valuetext={
        current
          ? date(current.key) + ", " + amount(current.count)
          : "All dates. Use arrow keys to choose a day."
      }
      onKeyDown={(e) => {
        const k = e.key;
        if (
          ![
            "ArrowLeft",
            "ArrowRight",
            "ArrowUp",
            "ArrowDown",
            "Home",
            "End",
            "Escape",
          ].includes(k)
        )
          return;
        e.preventDefault();
        const next =
          k === "Home"
            ? 0
            : k === "End"
              ? data.length - 1
              : k === "ArrowRight" || k === "ArrowUp"
                ? index + 1
                : index < 0
                  ? data.length - 1
                  : index - 1;
        select(
          k === "Escape"
            ? ""
            : data[Math.max(0, Math.min(data.length - 1, next))].key,
        );
      }}
      onPointerDownCapture={(e) => (start.current = [e.clientX, e.clientY])}
      onPointerCancel={() => (start.current = [])}
      onPointerUpCapture={(e) => {
        const [x, y] = start.current;
        if (
          !Number.isFinite(x) ||
          Math.hypot(e.clientX - x, e.clientY - y) > 10
        )
          return;
        const box = e.currentTarget.getBoundingClientRect(),
          i = Math.round(
            ((e.clientX - box.left - margin.left) /
              (box.width - margin.left - margin.right)) *
              (data.length - 1),
          );
        const key = data[Math.min(data.length - 1, Math.max(0, i))].key;
        select(chosen === key ? "" : key);
      }}
    >
      {compare && !reduced ? (
        <LineChart {...layout}>
          <ParticleLine
            colors={silver}
            dataKey="previous"
            density={3}
            effect="assemble"
            spread={110}
            stroke={silver[1]}
            strokeWidth={1.5}
          />
          <ParticleLine
            colors={gold}
            dataKey="count"
            effect="assemble"
            stroke={gold[1]}
          />
          <XAxis {...axis} />
          <ChartTooltip
            rows={(p) => [
              {
                color: gold[1],
                label: date(String(p.key)),
                value: amount(Number(p.count)),
              },
              {
                color: silver[1],
                label: date(String(p.prior)),
                value: amount(Number(p.previous)),
              },
            ]}
          />
        </LineChart>
      ) : (
        <AreaChart {...layout}>
          <Grid horizontal />
          {compare && (
            <Area dataKey="previous" stroke={silver[1]} fillOpacity={0} />
          )}
          <Area dataKey="count" stroke={gold[1]} />
          <XAxis {...axis} />
          <ChartTooltip
            rows={(p) => [
              { color: gold[1], label: metric, value: amount(Number(p.count)) },
              ...(compare
                ? [
                    {
                      color: silver[1],
                      label: date(String(p.prior)),
                      value: amount(Number(p.previous)),
                    },
                  ]
                : []),
            ]}
          />
          {!reduced && <ChartShaderReveal />}
        </AreaChart>
      )}
      {index >= 0 && (
        <div
          className="cursor"
          style={{
            left:
              margin.left +
              ((width - margin.left - margin.right) * index) /
                (data.length - 1),
          }}
        />
      )}
    </div>
  );
}
