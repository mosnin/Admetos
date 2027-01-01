import { Children, isValidElement, type ComponentProps, type OptionHTMLAttributes, type ReactNode } from "react";
import * as Apollo from "../../.apollo/build/controls";

export const CheckField = Apollo.Checkbox;

export const InputField = Apollo.InputBase;
export const TextControl = Apollo.TextareaBase;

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
    className={className} options={options}
    defaultValue={defaultValue !== undefined ? String(defaultValue) : options.find(option => !option.disabled)?.value ?? null}
    value={value === undefined ? undefined : String(value)}
    onChange={onValueChange}
    error={props["aria-invalid"] || undefined}
  />;
  return title ? <div title={title}>{control}</div> : control;
}
