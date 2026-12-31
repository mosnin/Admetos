import { useEffect, useRef, type ReactNode } from "react";
import { Check } from "../apollo";
import { cx } from "./ui";

export function Steps({step,children,className}:{step:string;direction?:1|-1;children:ReactNode;className?:string}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = panel.current?.querySelector<HTMLElement>("[autofocus], [data-autofocus], h1");
    first?.focus({preventScroll:true});
    window.scrollTo(0,0);
  },[step]);
  return <div key={step} ref={panel} className={cx("setup-step",className)}>{children}</div>;
}
export function StepProgress({at,of,className}:{at:number;of:number;className?:string}) {
  return <div className={cx("setup-progress",className)} role="progressbar" aria-label="Workspace setup" aria-valuenow={Math.min(at+1,of)} aria-valuemin={1} aria-valuemax={of}>
    {Array.from({length:of},(_,i)=><span key={i} data-on={i<=at}/>)}
  </div>;
}
export function StepHead({title,children}:{title:ReactNode;children?:ReactNode}) {
  return <header className="setup-title"><h1 tabIndex={-1}>{title}</h1>{children && <div>{children}</div>}</header>;
}
export function Choice({selected,onClick,title,children,icon}:{selected?:boolean;onClick:()=>void;title:ReactNode;children?:ReactNode;icon?:ReactNode}) {
  return <button type="button" className="setup-choice" aria-pressed={!!selected} onClick={onClick}>
    {icon}<span><strong>{title}</strong>{children && <small>{children}</small>}</span>
    <span className="setup-check">{selected && <Check size={15}/>}</span>
  </button>;
}
