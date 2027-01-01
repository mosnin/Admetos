import { Link2 as JigLink2 } from "@orbit/core/icons";
import { useEffect, useRef, useState } from "react";
import { Button, InputField } from "../../components/ui";
import { linkPath } from "./attachments";
import type { SourcePosition } from "./citation";
import type { MatchLink } from "./section-toolbar";
import "./position-link.css";

type Target = { at: SourcePosition; label: string };
type Props = {
  link: MatchLink;
  kind: "page" | "slide" | "time" | "cell";
  target: Target | (() => Target);
};

/** Resolve the playhead in the click handler so we never link to an
 * earlier timeupdate event. Keep the captured location stable for a
 * manual copy even while the recording continues to play. */
export function PositionLink({ link, kind, target }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const seq = useRef(0);
  const [result, report] = useState<{ label: string; manual?: string }>();
  useEffect(() => {
    if (!result || result.manual) return;
    const timer = window.setTimeout(() => report(undefined), 3500);
    return () => window.clearTimeout(timer);
  }, [result]);
  const copy = async () => {
    const { at, label } = typeof target === "function" ? target() : target;
    // A fresh internal link, never a signed download URL or the current
    // location (which could include a search, thread or picker request).
    const href = new URL(linkPath({ ...link, at }), location.origin).href;
    const operation = ++seq.current;
    try {
      await navigator.clipboard.writeText(href);
      if (operation === seq.current) report({ label });
    } catch {
      if (operation === seq.current) report({ label, manual: href });
    }
  };
  const dismiss = () => {
    seq.current++;
    report(undefined);
    button.current?.focus();
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        onClick={(event) => {
          button.current = event.currentTarget;
          void copy();
        }}
        aria-label={"Copy link to this " + kind + (result && !result.manual ? ". Copied · " + result.label : "")}
        title="Copy a link to this version. Recipients still need access."
      >
        <JigLink2 aria-hidden size={15} />
        {result && !result.manual ? "Copied · " + result.label : "Link to this " + kind}
      </Button>
      <span role="status" className="sr-only">
        {result && !result.manual && "Link copied for " + result.label + ". Access is unchanged."}
      </span>
      {result?.manual && (
        <div
          className="files-position-copy"
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape") {
              event.preventDefault();
              dismiss();
            }
          }}
        >
          <span>Copy link · {result.label} · Access is unchanged</span>
          <InputField
            key={result.manual}
            readOnly
            aria-label={"Link to this " + kind}
            onFocus={(event) => event.currentTarget.select()}
            autoFocus
            value={result.manual}
          />
          <Button type="button" size="sm" onClick={dismiss}>
            Done
          </Button>
        </div>
      )}
    </>
  );
}
