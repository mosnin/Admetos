import { RowAction } from "../../../components/actions";
import type { ReactNode } from "react";
import type { FileMenuItem as MenuItem } from "../menu-model";
import { FileMenu } from "../file-menu";
import { Menu } from "../../../components/data";
import { Select } from "../../../../.apollo/build/controls";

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
        <RowAction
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
        </RowAction>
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
  return (
    <div className={heading ? "library-switch" : "library-filter"} data-active={!!value}>
      <Select
        aria-label={label}
        value={value}
        placeholder={label}
        options={options}
        onChange={onChange}
        size="md"
      />
    </div>
  );
}
