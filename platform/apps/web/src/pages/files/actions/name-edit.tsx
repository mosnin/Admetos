import type { DriveItem } from "../../../client/types";
import type { OrbitIcon as Icon } from "@orbit/core/icons";
import { useState, useRef, useEffect } from "react";
import { validName } from "./naming";
import { InputField, cx, inputCls } from "../../../components/ui";

/**
 * A name edited where it is shown: the stem selected (everything for a folder) so typing replaces it and the
 * extension stays. Enter or leaving the field saves, Escape keeps the old name. A refused save keeps it open.
 */
export function NameEdit({ d, icon: I, onDone }: { d: DriveItem; icon: Icon; onDone: (name: string | null) => Promise<boolean> }) {
  const [name, setName] = useState(d.name);
  const input = useRef<HTMLInputElement>(null);
  // Busy while a save is out; done once one landed, so the blur that follows Enter or unmounting saves nothing twice.
  const busy = useRef(false);
  const done = useRef(false);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const dot = d.kind === "folder" ? -1 : d.name.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : d.name.length);
  }, [d.kind, d.name]);
  const valid = validName(name);
  const finish = async (save: boolean) => {
    if (busy.current || done.current) return;
    busy.current = true;
    const ok = await onDone(save && valid ? name.trim() : null);
    busy.current = false;
    done.current = ok;
    if (!ok) input.current?.focus();
  };
  return (
    <span className="cell-link w-full">
      <span className="file-tile rounded-lg" data-kind={d.kind}>
        <I size={16} />
      </span>
      <InputField
        className={cx(inputCls, "min-w-0 flex-1")}
        ref={input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={255}
        aria-label="Name"
        aria-invalid={!valid || undefined}
        autoComplete="off"
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (valid) void finish(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            void finish(false);
          }
        }}
        onBlur={() => void finish(true)}
      />
    </span>
  );
}
