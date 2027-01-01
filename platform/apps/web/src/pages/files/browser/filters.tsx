import type { ReactNode } from "react";
import type { FileMenuItem as MenuItem } from "../menu-model";
import { FileMenu } from "../file-menu";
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
  return <FileMenu {...{ children, label, items, align, beside, buttonClass }} />;
}

type Choice = { value: string; label: string };

export function Filter({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Choice[];
  heading?: boolean;
}) {
  return (
      <Select
        aria-label={label}
        value={value}
        placeholder={label}
        options={options}
        onChange={onChange}
        size="md"
      />
  );
}
