import { useRef, useEffect, type ReactNode } from "react";
import { Activity, ArrowRight, AtSign, ChartColumn, Check, ChevronRight, ChevronDown,
  CircleUserRound, Clock, Cpu, CreditCard, Grid2x2, Home, Inbox, Layers2, MessageCircle, Pause, Play, Plus,
  RefreshCw, Rows3, Search, ShieldCheck, Users, WorkspacePlug, X, type Glyph } from "./apollo";

const icons = {
  plus: Plus, play: Play, pause: Pause, bolt: Cpu, next: ChevronRight, after: ArrowRight, at: AtSign,
  refresh: RefreshCw, volume: Activity, overview: Home, eval: ShieldCheck, more: Rows3, activity: ChartColumn,
  home: Grid2x2, team: Users, integrations: WorkspacePlug, usage: CreditCard, search: Search, down: ChevronDown,
  x: X, compare: Layers2, layers: Layers2, check: Check, choice: MessageCircle, time: Clock, account: CircleUserRound,
  requests: Inbox,
} satisfies Record<string,Glyph>;
export function Icon({name}: {name: keyof typeof icons}) {
  const Symbol = icons[name];
  return <Symbol size={18} />;
}

export function Panel({
  title,
  children,
  close,
  back,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  back?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    d.querySelector<HTMLElement>("[data-focus]")?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="pt"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="inside">
        <div className="panelTitle">
          {back && (
            <button className="back" onClick={back}>
              Back
            </button>
          )}
          <h2 id="pt">{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
