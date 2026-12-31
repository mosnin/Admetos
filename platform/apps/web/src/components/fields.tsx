import { Children, isValidElement, type ComponentProps, type OptionHTMLAttributes, type ReactNode } from "react";
import { twMerge } from "tailwind-merge";
import * as Apollo from "../../.apollo/build/controls";

export const CheckField = Apollo.Checkbox;

// Compact fields stay directly in their toolbar, table or document grid.
// The Apollo base controls supply refs and caret behavior without another flex box.
export function InputField({ className, type, ...props }: ComponentProps<typeof Apollo.InputBase>) {
  const custom = type === "color" || type === "range";
  return <Apollo.InputBase {...props} type={type}
    className={twMerge(custom ? "h-auto w-auto rounded-none border-0 p-0" : "apollo-input min-w-0 text-sm", className)} />;
}

export function TextControl({ className, ...props }: ComponentProps<typeof Apollo.TextareaBase>) {
  return <Apollo.TextareaBase {...props} className={twMerge("apollo-textarea min-h-0 min-w-0 text-sm", className)} />;
}

type ChoiceProps = Pick<ComponentProps<typeof Apollo.Select>, "id" | "name" | "ref" | "disabled" | "required" | "aria-label" | "className"> & {
  title?: string;
  defaultValue?: string | number;
  "aria-invalid"?: boolean;
  children?: ReactNode;
  value?: string | number;
  onValueChange?: (value: string) => void;
};

function choices(children: ReactNode, group?: string): ComponentProps<typeof Apollo.Select>["options"] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<OptionHTMLAttributes<HTMLOptionElement>>(child)) return [];
    if (child.type === "optgroup") return choices(child.props.children, child.props.label);
    if (child.type !== "option") return [];
    const { children: text, label, value, disabled } = child.props;
    const name = label ?? Children.toArray(text).join("");
    return [{ label: name, value: String(value ?? name), disabled: !!disabled, ...(group ? { description: group } : {}) }];
  });
}

// Existing forms supply the actual options, including translated labels, numeric
// values and disabled choices. Apollo owns selection, focus, typeahead and placement.
export function Select({ value, defaultValue, onValueChange, children, className, title, ...props }: ChoiceProps) {
  const options = choices(children);
  const control = <Apollo.Select {...props}
    className={twMerge("apollo-choice", className)} options={options}
    defaultValue={defaultValue !== undefined ? String(defaultValue) : options.find(option => !option.disabled)?.value ?? null}
    value={value === undefined ? undefined : String(value)}
    onChange={onValueChange}
    error={props["aria-invalid"] || undefined}
  />;
  return title ? <div title={title}>{control}</div> : control;
}
