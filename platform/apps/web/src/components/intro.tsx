import type { RefObject } from "react";
import { Popover } from "../../.apollo/build/controls";
import { Link } from "react-router";
import type { SetupState } from "../client/types";
import { SETUP_STEPS, stepsDone } from "../lib/onboarding/steps";
import { CheckCircle } from "./icons";
import { cx } from "./ui";

/** A small progress ring for the Get started row. */
export function ProgressRing({ value, total }: { value: number; total: number }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-label={`${value} of ${total} done`} role="img">
      <circle cx="8" cy="8" r={r} fill="none" stroke="color-mix(in srgb, var(--foreground) 12%, transparent)" strokeWidth="2.25" />
      <circle cx="8" cy="8" r={r} fill="none" stroke="var(--primary)" strokeWidth="2.25" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.12, value / total))} style={{ transition: "stroke-dashoffset 500ms var(--ease-out)" }} />
    </svg>
  );
}

/** The Get started list, beside its row (under it on a phone). */
export function GettingStarted({ anchor, setup, onClose }: { anchor: RefObject<HTMLElement | null>; setup: SetupState; onClose: () => void }) {
  const done = stepsDone(setup);
  const count = SETUP_STEPS.filter((s) => done[s.id]).length;
  return (
    <Popover
      open
      anchor={anchor}
      onClose={onClose}
      aria-label="Get started"
      side={window.matchMedia("(max-width: 767px)").matches ? "bottom" : "right"}
      width={288}
      offset={10}
    >
      <div className="flex items-center gap-2 px-2 py-1.5 text-[13px] font-medium">
        Get started
        <span className="ml-auto text-xs font-normal text-muted-foreground tabular">
          {count} of {SETUP_STEPS.length}
        </span>
      </div>
      <ol className="mt-1 space-y-px">
        {SETUP_STEPS.map((s) => (
          <li key={s.id}>
            <Link to={`/welcome?step=${s.id}`} onClick={onClose} className={cx("press flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-muted", done[s.id] && "text-muted-foreground")}>
              <CheckCircle size={16} strokeWidth={done[s.id] ? 2 : 1.5} className={done[s.id] ? "text-primary" : "text-faint"} />
              {s.label}
            </Link>
          </li>
        ))}
      </ol>
    </Popover>
  );
}
