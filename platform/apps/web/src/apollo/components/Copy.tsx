import { Check, Copy as Clipboard } from "lucide-react";
import { useState } from "react";

export function Copy({ text, label, compact = false }: { text: string; label: string; compact?: boolean }) {
  // Reset the success message whenever the item being copied changes.
  return <ClipboardControl key={text} value={text} label={label} compact={compact}/>;
}

function ClipboardControl({ value, label, compact }: { value: string; label: string; compact: boolean }) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  const copied = status === "copied";
  const title = copied ? "Copied" : label;
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }
  return <>
    <button className="orbit-button" type="button" data-size="sm" data-variant={compact ? "ghost" : "secondary"}
      data-icon={compact || undefined} onClick={copy} onBlur={() => copied && setStatus("idle")}
      aria-label={label} title={label}>
      {copied ? <Check aria-hidden/> : <Clipboard aria-hidden/>}
      <span aria-live="polite" className={compact ? "orbit-sr" : undefined}>{title}</span>
    </button>
    {status === "manual" && <span className="orbit-copy-manual" role="status">
      Select and copy this text
      <textarea className="orbit-field" readOnly onFocus={e => e.currentTarget.select()} value={value}/>
    </span>}
  </>;
}
