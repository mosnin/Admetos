import { RowAction } from "../../components/actions";
import { type ReactNode } from "react";
import type { Format } from "./markdown";

const commands: [Format, string, ReactNode, string?][] = [
  ["title", "Title", "H1"],
  ["heading", "Heading", "H2"],
  ["bold", "Bold", <strong key="bold">B</strong>, "B"],
  ["italic", "Italic", <em key="italic">I</em>, "I"],
  ["strike", "Strikethrough", <s key="strike">S</s>],
  ["code", "Inline code", <code key="code">&lt;/&gt;</code>],
  ["link", "Insert link", "Link", "K"],
  ["bullet", "Bulleted list", "• List"],
  ["task", "Checklist", "☐ Task"],
  ["quote", "Block quote", "“ Quote"],
];

export function FormatBar({ apply, disabled }: { apply: (command: Format) => void; disabled: boolean }) {
  return (
    <div className="files-format-bar" role="group" aria-label="Format document">
      {commands.map(([command, name, content, key]) => (
        <RowAction
          key={command}
          type="button"
          disabled={disabled}
          aria-label={name}
          aria-keyshortcuts={key ? "Control+" + key + " Meta+" + key : undefined}
          title={key ? name + " (Ctrl/⌘ + " + key + ")" : name}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => apply(command)}
        >
          {content}
        </RowAction>
      ))}
    </div>
  );
}
