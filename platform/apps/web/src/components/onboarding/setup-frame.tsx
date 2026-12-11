// Setup's frame and controls: the split frame (one task on the left, the workspace taking shape on the right),
// chips, choices, swatches and the screen's one action. Ported from Chippi's setup frame
// (apps/web/components/onboarding/setup-frame.tsx, the owner's own code) to react-router and Admetos tokens;
// the classes live in styles/setup.css. Presentational only: nothing here fetches or saves.
import { type ReactNode, useEffect } from "react";
import { BrandLogo } from "../brand-logo";
import { Check } from "../icons";

/** Number keys choose, Enter continues, Escape goes back. Typing in a field is left alone, except Enter. */
export function useSetupKeys(keys: { onNumber?: (index: number) => void; onEnter?: () => void; onEscape?: () => void }) {
  const { onNumber, onEnter, onEscape } = keys;
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const typing = target ? ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable : false;
      if (event.key === "Escape" && onEscape) return onEscape();
      // A focused button or link handles its own Enter.
      if (event.key === "Enter" && onEnter && !(target && ["BUTTON", "A"].includes(target.tagName))) {
        event.preventDefault();
        return onEnter();
      }
      if (typing) return;
      if (onNumber && /^[1-9]$/.test(event.key)) onNumber(Number(event.key) - 1);
      if (onNumber && event.key === "0") onNumber(9);
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [onNumber, onEnter, onEscape]);
}

/** The page and the outer card. `preview` is the right-hand panel; on a phone it gives way to a task's `strip`. */
export function SetupFrame({ children, preview }: { children: ReactNode; preview: ReactNode }) {
  return (
    <main className="ob-page">
      <div className="ob-frame" data-squircle="">
        <div className="ob-task">{children}</div>
        <aside aria-hidden="true" className="ob-preview">
          {preview}
        </aside>
      </div>
    </main>
  );
}

interface Action {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}

/** The task column: one title, at most a line under it, the control, then one solid action and at most one quiet one. */
export function Task({ greeting, title, subtitle, children, strip, primary, secondary, note, stepKey }: { greeting?: ReactNode; title: string; subtitle?: ReactNode; children?: ReactNode; strip?: ReactNode; primary: Action; secondary?: Action; note?: ReactNode; stepKey: string }) {
  return (
    <>
      {greeting ? (
        <div className="ob-greeting">{greeting}</div>
      ) : (
        <span className="ob-mark">
          <BrandLogo brand="admetos" size={28} />
        </span>
      )}
      <div key={stepKey} className="ob-enter flex min-h-0 flex-1 flex-col">
        <h1 className="ob-title">{title}</h1>
        {subtitle ? <p className="ob-subtitle">{subtitle}</p> : null}
        <div className="ob-body">{children}</div>
        {strip ? <div className="mt-4 hidden max-[860px]:block">{strip}</div> : null}
      </div>
      <div className="ob-actions">
        {note ? (
          <p role="status" className="ob-meta">
            {note}
          </p>
        ) : null}
        <button type="button" className="ob-btn" data-tone="primary" onClick={primary.onClick} disabled={primary.disabled || primary.busy} aria-busy={primary.busy || undefined}>
          {primary.label}
        </button>
        {secondary ? (
          <button type="button" className="ob-btn" data-tone="ghost" onClick={secondary.onClick} disabled={secondary.disabled}>
            {secondary.label}
          </button>
        ) : null}
      </div>
    </>
  );
}

function Kbd({ index }: { index: number }) {
  return (
    <kbd aria-hidden="true" className="ob-kbd">
      {(index + 1) % 10}
    </kbd>
  );
}

export function CheckMark() {
  return (
    <span aria-hidden="true" className="ob-check">
      <Check size={12} />
    </span>
  );
}

/** Chips: several may be on. */
export function ChipSelect<T extends string>({ label, options, selected, onToggle }: { label: string; options: { id: T; label: string; lead?: ReactNode }[]; selected: readonly T[]; onToggle: (id: T) => void }) {
  return (
    <div role="group" aria-label={label} className="ob-chips">
      {options.map((o, i) => (
        <button key={o.id} type="button" aria-pressed={selected.includes(o.id)} onClick={() => onToggle(o.id)} className="ob-chip press">
          {o.lead}
          <span className="min-w-0">{o.label}</span>
          {i < 10 ? <Kbd index={i} /> : null}
        </button>
      ))}
    </div>
  );
}

/** One decision on a track: the chosen row is raised, with the check. */
export function OptionList<T extends string>({ label, options, value, onChange }: { label: string; options: { id: T; label: string; detail?: string; lead?: ReactNode }[]; value: T | null; onChange: (id: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="ob-choices">
      {options.map((o, i) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value} onClick={() => onChange(o.id)} className="ob-choice">
          <CheckMark />
          {o.lead}
          <span className="ob-choice-text">
            <span className="ob-choice-label">{o.label}</span>
            {o.detail ? <span className="ob-choice-detail">{o.detail}</span> : null}
          </span>
          <Kbd index={i} />
        </button>
      ))}
    </div>
  );
}
