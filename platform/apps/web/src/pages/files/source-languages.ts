import { StreamLanguage, type StreamParser } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { extension } from "./formats";

// The filename selects a local parser. It can never supply a module path,
// URL, interpreter, language server or executable configuration.
type Language = { title: string; extensions: string[]; load: () => Promise<Extension> };
const mode = (title: string, extensions: string, load: Language["load"]): Language => ({ title, extensions: extensions.split(" "), load });
const stream = (parser: StreamParser<unknown>) => StreamLanguage.define(parser);
const clike = (id: "c" | "cpp" | "java" | "csharp" | "kotlin" | "dart" | "scala") => async () =>
  stream((await import("@codemirror/legacy-modes/mode/clike"))[id]);
const js =
  (typescript = false, jsx = false) =>
  async () =>
    (await import("@codemirror/lang-javascript")).javascript({ typescript, jsx });

export const languages = [
  mode("JavaScript", "js mjs cjs", js()),
  mode("TypeScript", "ts mts cts", js(true)),
  mode("Python", "py pyw", async () => (await import("@codemirror/lang-python")).python()),
  mode("JSX", "jsx", js(false, true)),
  mode("TSX", "tsx", js(true, true)),
  mode("HTML", "html htm", async () => (await import("@codemirror/lang-html")).html()),
  mode("CSS", "css", async () => (await import("@codemirror/lang-css")).css()),
  mode("JSON", "json jsonl ndjson ipynb", async () => stream((await import("@codemirror/legacy-modes/mode/javascript")).json)),
  mode("SQL", "sql", async () => stream((await import("@codemirror/legacy-modes/mode/sql")).standardSQL)),
  mode("Shell", "sh bash zsh", async () => stream((await import("@codemirror/legacy-modes/mode/shell")).shell)),
  mode("C", "c h", clike("c")),
  mode("C++", "cpp cc hpp", clike("cpp")),
  mode("C#", "cs", clike("csharp")),
  mode("Dart", "dart", clike("dart")),
  mode("Diff", "diff patch", async () => stream((await import("@codemirror/legacy-modes/mode/diff")).diff)),
  mode("Go", "go", async () => stream((await import("@codemirror/legacy-modes/mode/go")).go)),
  mode("Java", "java", clike("java")),
  mode("Kotlin", "kt kts", clike("kotlin")),
  mode("Lua", "lua", async () => stream((await import("@codemirror/legacy-modes/mode/lua")).lua)),
  mode("Perl", "pl", async () => stream((await import("@codemirror/legacy-modes/mode/perl")).perl)),
  mode("PowerShell", "ps1", async () => stream((await import("@codemirror/legacy-modes/mode/powershell")).powerShell)),
  mode("R", "r", async () => stream((await import("@codemirror/legacy-modes/mode/r")).r)),
  mode("Ruby", "rb", async () => stream((await import("@codemirror/legacy-modes/mode/ruby")).ruby)),
  mode("Rust", "rs", async () => stream((await import("@codemirror/legacy-modes/mode/rust")).rust)),
  mode("Scala", "scala", clike("scala")),
  mode("SCSS", "scss", async () => stream((await import("@codemirror/legacy-modes/mode/css")).sCSS)),
  mode("Swift", "swift", async () => stream((await import("@codemirror/legacy-modes/mode/swift")).swift)),
  mode("TOML", "toml", async () => stream((await import("@codemirror/legacy-modes/mode/toml")).toml)),
  mode("XML", "xml svg", async () => stream((await import("@codemirror/legacy-modes/mode/xml")).xml)),
  mode("YAML", "yaml yml", async () => stream((await import("@codemirror/legacy-modes/mode/yaml")).yaml)),
];

export function languageFor(name: string) {
  const ext = extension(name.trim());
  return languages.find((l) => l.extensions.includes(ext));
}
export function changeLanguage(name: string, next: Language) {
  const clean = name.trim();
  const prior = languageFor(clean);
  if (prior === next) return clean;
  // An unfamiliar suffix may be part of the user's base name.
  const dot = clean.lastIndexOf(".");
  const stem = clean.slice(0, prior && dot > 0 ? dot : clean.length).replace(/\.+$/, "") || "Snippet";
  return stem + "." + next.extensions[0];
}
