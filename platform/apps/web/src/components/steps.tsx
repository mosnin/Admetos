// One thing at a time: the step flow used by setup. Ported from Podium's apps/web/src/components/steps.tsx (our own
// code), unchanged but for this header and the import path.
//
// A step slides in from the side it's coming from and leaves the way it came back, so forward and back share one
// path. Critically damped springs, no bounce: nothing here was flicked. The outgoing step is quicker than the
// incoming one. Reduced motion gets a short cross-fade. Focus moves to the new step's first field.
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useRef } from "react";
import { cx } from "./ui";

const SPRING = { type: "spring", bounce: 0, duration: 0.42 } as const;
const EXIT = { duration: 0.18, ease: [0.4, 0, 1, 1] } as const;

export function Steps({ step, direction = 1, children, className }: { step: string; direction?: 1 | -1; children: ReactNode; className?: string }) {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  // Hand focus to the step that just arrived, so the keyboard follows the screen.
  useEffect(() => {
    const id = setTimeout(() => ref.current?.querySelector<HTMLElement>("[data-autofocus], input:not([type=hidden]), textarea, select")?.focus({ preventScroll: true }), 60);
    return () => clearTimeout(id);
  }, [step]);
  return (
    <div className={cx("relative", className)}>
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.div
          key={step}
          ref={ref}
          custom={direction}
          variants={{
            enter: (d: number) => (reduce ? { opacity: 0 } : { opacity: 0, x: d * 28, filter: "blur(4px)" }),
            center: { opacity: 1, x: 0, filter: "blur(0px)", transition: reduce ? { duration: 0.2 } : SPRING },
            exit: (d: number) => (reduce ? { opacity: 0, transition: { duration: 0.12 } } : { opacity: 0, x: d * -20, filter: "blur(3px)", transition: EXIT }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
        >
          <Leaving>{children}</Leaving>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** A slim segmented bar: where you are in a flow, without numbers to read. */
export function StepProgress({ at, of, className }: { at: number; of: number; className?: string }) {
  return (
    <div className={cx("flex gap-1.5", className)} role="progressbar" aria-valuemin={1} aria-valuemax={of} aria-valuenow={at + 1} aria-label={`Step ${at + 1} of ${of}`}>
      {Array.from({ length: of }, (_, i) => (
        <span key={i} className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-foreground transition-transform duration-[var(--duration-medium)] ease-[var(--ease-out)]" style={{ transform: `scaleX(${i <= at ? 1 : 0})`, transformOrigin: "left" }} />
        </span>
      ))}
    </div>
  );
}

/** The heading block every step starts with. */
export function StepHead({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-7">
      <h1 className="text-[26px] font-medium leading-tight tracking-[-0.025em]">{title}</h1>
      {children && <p className="mt-1.5 text-[15px] text-muted-foreground">{children}</p>}
    </div>
  );
}

/** A large tappable choice, for questions with a handful of answers. */
export function Choice({ selected, onClick, title, children, icon }: { selected?: boolean; onClick: () => void; title: ReactNode; children?: ReactNode; icon?: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cx(
        "press flex w-full items-center gap-3.5 rounded-[14px] border px-4 py-3.5 text-left transition-colors duration-[var(--duration-quick)]",
        selected ? "border-foreground bg-subtle" : "border-border bg-card hover:bg-subtle",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium">{title}</span>
        {children && <span className="mt-0.5 block text-[13px] text-muted-foreground">{children}</span>}
      </span>
    </button>
  );
}

/** A step on its way out can't be clicked, typed into or read out: only the arriving step is live. */
function Leaving({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <div inert={!present} aria-hidden={!present || undefined}>
      {children}
    </div>
  );
}
