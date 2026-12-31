import type { ReactNode } from "react";
import type { FileMenuItem as MenuItem } from "../menu-model";
import { FileMenu } from "../file-menu";
import { Menu } from "../../../components/data";
import { SymbolIcon } from "../symbol";

export function Options({
  children,
  label,
  items,
  align,
  beside,
  buttonClass,
}: {
  children: ReactNode;
  label: string;
  items: MenuItem[];
  align?: "start" | "end";
  beside?: boolean;
  buttonClass?: string;
}) {
  if (label !== "Sort files") return <FileMenu {...{ children, label, items, align, beside, buttonClass }} />;
  return (
    <Menu
      label={label}
      items={items}
      align={align ?? "end"}
      beside={beside}
      trigger={({ open, toggle, ref }) => (
        <button
          type="button"
          ref={ref}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={label + " · " + items.find((i) => i.checked)?.label}
          title={label}
          className={buttonClass ?? "files-glyph files-more"}
          onClick={toggle}
        >
          {children}
        </button>
      )}
    />
  );
}

type Choice = { value: string; label: string };

export function Filter({
  label,
  value,
  onChange,
  options,
  heading,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Choice[];
  heading?: boolean;
}) {
  const text = options.find((o) => o.value === value)?.label ?? label;
  return (
    <label
      className={heading ? "files-space-trigger" : "files-select"}
      data-active={!!value}
      title={heading ? "Change space · " + text : undefined}
    >
      {heading ? <SymbolIcon name="down" size={18} /> : <span>{text}</span>}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        {options.map((o) => (
          <option value={o.value} key={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
