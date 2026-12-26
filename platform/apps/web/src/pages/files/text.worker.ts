// Parse untrusted text off the UI thread. Only plain tokens cross back to the
// renderer. The caller stops the worker on navigation or a parsing timeout.
import "./prism-config";
import Prism from "prismjs";
import "prismjs/components/prism-typescript";
import "prismjs/components/prism-jsx";
import "prismjs/components/prism-tsx";
import "prismjs/components/prism-python";
import "prismjs/components/prism-bash";
import "prismjs/components/prism-c";
import "prismjs/components/prism-cpp";
import "prismjs/components/prism-java";
import "prismjs/components/prism-go";
import "prismjs/components/prism-rust";
import "prismjs/components/prism-sql";
import "prismjs/components/prism-json";
import "prismjs/components/prism-yaml";
import { marked } from "marked";

const languages: Record<string, string> = {
  ts: "typescript",
  js: "javascript",
  mts: "typescript",
  mjs: "javascript",
  py: "python",
  sh: "bash",
  zsh: "bash",
  yml: "yaml",
  h: "c",
  hpp: "cpp",
  rs: "rust",
  html: "markup",
  xml: "markup",
  svg: "markup",
};
export type Fragment = { token: string; text: string };
self.onmessage = ({ data }: MessageEvent<{ text: string; ext: string; markdown: boolean }>) => {
  const { text, ext, markdown } = data;
  if (markdown) {
    const tokens = marked.lexer(text);
    self.postMessage(tokens);
    return;
  }
  const grammar = Prism.languages[languages[ext] ?? ext];
  const output: Fragment[] = [];
  function append(value: Prism.TokenStream, token = "", depth = 0): void {
    if (depth > 32 || output.length > 30000) throw new Error("Text too complex");
    if (typeof value === "string") output.push({ token, text: value });
    else if (Array.isArray(value)) for (const part of value) append(part, token, depth + 1);
    else append(value.content, value.type, depth + 1);
  }
  if (grammar && typeof grammar === "object") append(Prism.tokenize(text, grammar));
  self.postMessage(output);
};
