// The screen as a person (and an assistive technology) meets it: Playwright's aria snapshot, parsed into a tree.
// Calm and Truth read this tree, so a control is counted under the same role and name a job's script targets it by.

export interface AriaNode {
  role: string;
  name: string;
  /** Inline text (`- text: ...`, `- paragraph: ...`, or a node's value after the colon). */
  text: string;
  attrs: string[];
  children: AriaNode[];
}

/** Roles a person can act on. */
export const INTERACTIVE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "combobox",
  "option",
  "slider",
  "spinbutton",
  "treeitem",
]);

/** Roles whose text is a record the person owns or reads (content), not the product's chrome. */
export const CONTENT = new Set(["row", "cell", "gridcell", "listitem", "article", "option", "treeitem", "textbox", "searchbox", "blockquote"]);

function unquoteYaml(s: string): string {
  s = s.trim();
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

/** Splits `key: value` at the first colon that is outside double quotes and brackets. */
function splitColon(s: string): [string, string | null] {
  let q = false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && q) {
      i++;
      continue;
    }
    if (c === '"') q = !q;
    else if (!q && c === "[") depth++;
    else if (!q && c === "]") depth--;
    else if (!q && depth === 0 && c === ":") return [s.slice(0, i), s.slice(i + 1)];
  }
  return [s, null];
}

function parseHead(head: string): { role: string; name: string; attrs: string[] } {
  const m = /^([a-zA-Z/][\w/-]*)\s*(?:"((?:[^"\\]|\\.)*)")?\s*((?:\[[^\]]*\]\s*)*)$/.exec(head.trim());
  if (!m) return { role: head.trim(), name: "", attrs: [] };
  const name = m[2] !== undefined ? (JSON.parse(`"${m[2]}"`) as string) : "";
  const attrs = [...(m[3] ?? "").matchAll(/\[([^\]]*)\]/g)].map((a) => a[1]!);
  return { role: m[1]!, name, attrs };
}

export function parseAria(snapshot: string): AriaNode {
  const root: AriaNode = { role: "root", name: "", text: "", attrs: [], children: [] };
  const stack: { indent: number; node: AriaNode }[] = [{ indent: -1, node: root }];
  for (const line of snapshot.split("\n")) {
    const m = /^(\s*)- (.*)$/.exec(line);
    if (!m) continue;
    const indent = m[1]!.length;
    let body = m[2]!;
    // A whole entry may be single-quoted when its head holds a colon.
    let value: string | null = null;
    if (body.startsWith("'")) {
      const end = body.indexOf("':");
      if (end > 0) {
        value = body.slice(end + 2);
        body = body.slice(1, end).replace(/''/g, "'");
      } else body = unquoteYaml(body);
      if (value === null) [body, value] = splitColon(body);
    } else [body, value] = splitColon(body);
    const { role, name, attrs } = parseHead(body);
    if (role.startsWith("/")) continue; // a property such as /url or /placeholder
    const node: AriaNode = { role, name, text: value && value.trim() ? unquoteYaml(value) : "", attrs, children: [] };
    while (stack.length > 1 && stack[stack.length - 1]!.indent >= indent) stack.pop();
    stack[stack.length - 1]!.node.children.push(node);
    stack.push({ indent, node });
  }
  return root;
}

export interface Control {
  role: string;
  name: string;
}

/** Every control on the screen, in document order. */
export function controls(root: AriaNode): Control[] {
  const out: Control[] = [];
  const walk = (n: AriaNode) => {
    if (INTERACTIVE.has(n.role)) out.push({ role: n.role, name: n.name });
    n.children.forEach(walk);
  };
  walk(root);
  return out;
}

export const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));

export interface Copy {
  /** A word of visible copy, where it sits, and the control it names (if any). */
  word: string;
  content: boolean;
  control: Control | null;
}

/**
 * Every word of visible copy, once: a control's words are its name (its children are not counted again); text under a
 * record role (a row, a cell, a list item) is content.
 */
export function copy(root: AriaNode): Copy[] {
  const out: Copy[] = [];
  const walk = (n: AriaNode, content: boolean) => {
    const inContent = content || CONTENT.has(n.role);
    if (INTERACTIVE.has(n.role)) {
      for (const w of words(n.name)) out.push({ word: w, content: inContent, control: { role: n.role, name: n.name } });
      return;
    }
    if (n.text) for (const w of words(n.text)) out.push({ word: w, content: inContent, control: null });
    // A heading or a named region states its name once; its children repeat it.
    if (n.children.length === 0 && n.name && !n.text) for (const w of words(n.name)) out.push({ word: w, content: inContent, control: null });
    n.children.forEach((c) => walk(c, inContent));
  };
  walk(root, false);
  return out;
}

/** A target pattern: `{...}` placeholders match any text, so "Actions for {file}" names every row's actions. */
export function targetPattern(t: { role: string; name: string; exact?: boolean }): { role: string; re: RegExp } {
  const parts = t.name.split(/\{[^}]+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const body = parts.join(".+");
  return { role: t.role, re: t.exact === false ? new RegExp(body, "i") : new RegExp(`^${body}$`, "i") };
}

export const matches = (c: Control, p: { role: string; re: RegExp }) => c.role === p.role && p.re.test(c.name);
