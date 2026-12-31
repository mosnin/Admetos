import { InlineAction } from "../../apps/web/src/components/actions";
import { type ReactNode, useEffect, useRef } from "react";
import {
  Activity, ArrowDownRight, AtSign, AudioLines, ChartBars, Check, ChevronDown,
  ChevronRight, Clock, CreditCard, Dialog, FolderOpen, Grid2x2, House, Key, Layers2, PanelLeft,
  Pause, Play, Plus, Power, RefreshCw, Search, ShieldCheck, SquareCheck, User, Users, WorkspacePlug, X,
} from "../../apps/web/.apollo/build/controls";

const glyphs = {
  plus: Plus, play: Play, pause: Pause, bolt: Power, next: ChevronRight, after: ArrowDownRight,
  at: AtSign, refresh: RefreshCw, volume: AudioLines, overview: House, eval: ShieldCheck,
  more: PanelLeft, activity: ChartBars, home: Grid2x2, team: Users, integrations: WorkspacePlug,
  usage: CreditCard, search: Search, down: ChevronDown, x: X, compare: Activity, layers: Layers2,
  check: Check, choice: SquareCheck, time: Clock, account: User, files: FolderOpen, key: Key,
} as const;

export function Icon({ name }: { name: keyof typeof glyphs }) {
  const Symbol = glyphs[name];
  return <Symbol aria-hidden size={18} />;
}

export function Panel({ title, children, close, back }: {
  title: string;
  children: ReactNode;
  close: () => void;
  back?: () => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.querySelector<HTMLElement>("[data-focus]")?.focus();
  }, [title]);
  return (
    <Dialog open width={528} className="company-panel" onOpenChange={(shown) => { if (!shown) close(); }}
      title={<span className="company-panel-heading">
        {back && <InlineAction type="button" className="back" onClick={back}>Back</InlineAction>}
        {title}
      </span>}>
      <div className="inside" ref={body}>{children}</div>
    </Dialog>
  );
}
