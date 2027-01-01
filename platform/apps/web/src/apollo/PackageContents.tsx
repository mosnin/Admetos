import { useEffect, useRef, useState } from "react";
import { ArrowDownToLine, FileCode2, X } from "lucide-react";
import { inspectPackage } from "./installer.mjs";
import type { Host, Profile } from "./clients";
import { Copy } from "./components/Copy";
import { SegmentedControl } from "./components/SegmentedControl";

const formats = [
  ["http/mcp.json", "Streamable HTTP", "Merge the server into a client that uses mcpServers. Select OAuth when asked."],
  ["http/cursor.json", "Cursor or Grok Build", "Merge this server into your editor’s MCP settings. Cursor uses .cursor/mcp.json. Keep workspace details out of version control."],
  ["http/gemini-settings.json", "Gemini CLI", "Merge the entry into your Gemini settings. Keep trust disabled and approve tools individually."],
  ["http/codex.toml", "Codex", "Merge into your user config.toml. Select this server in Codex and sign in with OAuth."],
  ["http/connection.json", "Address and issuer", "Use these details with a client that supports Streamable HTTP. Confirm the issuer independently."],
] as const;
type Tab = "settings" | "skills" | "direct";

function Save({ file, value, slug }: { file: string; value: string; slug: string }) {
  const [href, link] = useState("");
  useEffect(() => {
    const uri = URL.createObjectURL(new Blob([value], { type: "text/plain;charset=utf-8" }));
    link(uri);
    return () => URL.revokeObjectURL(uri);
  }, [value]);
  return href ? <a className="orbit-button" href={href} data-size="sm" data-variant="outline"
    download={"admetos-" + slug + "-" + file.replace("http/","")}><ArrowDownToLine/>Save file</a> : null;
}

export default function PackageContents({ host, slug, profile, product, target, close }: {
  host: Host; slug: string; profile: Profile; product: string[];
  target: { base: string; issuer: string }; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const text = useRef<HTMLPreElement>(null);
  const [tab, choose] = useState<Tab>("settings");
  const [picked, pick] = useState("");
  const [files, fill] = useState<Map<string, string | Uint8Array>>();
  const [failed, fail] = useState(false);
  const ticketed = profile === "ticketed";
  // The parent is keyed by the entire destination and package selection.
  const selection = useRef({ workspace: slug, product, profile, ...target });
  useEffect(() => {
    let current = true;
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    inspectPackage(selection.current).then(data => { if (current) fill(data); },
      () => { if (current) fail(true); });
    return () => { current = false; };
  }, []);
  const prefix = host.id === "kit" ? "" : host.id + "/";
  const all = Array.from(files?.keys() ?? []);
  const included = all.filter(path => path.startsWith(prefix));
  const guides = included.filter(path => path.startsWith((prefix || "portable/") + "skills/") && path.endsWith("/SKILL.md"));
  const settings = included.filter(path => /\.(?:toml|json)$/.test(path) && !path.startsWith("http/"));
  const direct = formats.filter(([path]) => files?.has(path));
  const options = tab === "direct" ? direct.map(([name]) => name) : tab === "skills" ? guides : settings;
  const preferred = host.id === "cursor" || host.id === "grok-build" ? "http/cursor.json" :
    host.id === "gemini" ? "http/gemini-settings.json" : host.id === "kit" ? "http/codex.toml" : "http/mcp.json";
  const fallback = tab === "direct" ? preferred : options.find(name => /\/(?:\.?mcp|gemini-extension)\.json$/.test(name));
  const file = options.find(path => path === picked) ?? fallback ?? options[0] ?? "";
  const contents = files?.get(file);
  const shown = (path: string) => tab === "direct" ? direct.find(([id]) => id === path)?.[1]
    : tab === "skills" ? path.split("/").at(-2) : path.slice(prefix.length);
  useEffect(() => { text.current?.scrollTo(0,0); }, [file]);
  return <dialog className="package-dialog" ref={dialog} aria-labelledby="package-title" onClose={close}
    onClick={event => { if (event.target === dialog.current) dialog.current?.close(); }}>
    <div>
      <header>
        <span><small>{slug} · {ticketed ? "One-time reads" : "Standard"}</small>
          <h2 id="package-title">{host.id === "kit" ? "Complete kit" : host.title + " package"}</h2></span>
        <button type="button" className="orbit-button" data-variant="secondary" data-icon aria-label="Close package" onClick={() => dialog.current?.close()}><X/></button>
      </header>
      {failed ? <p role="alert">The local package could not be read. Close and try again over HTTPS.</p> :
        !files ? <p role="status">Preparing files locally…</p> : <>
          <SegmentedControl label="Package contents" value={tab} onChange={(next: Tab) => { choose(next); pick(""); }} options={[
            { value: "settings", label: "Setup files" }, { value: "skills", label: "Skills (" + guides.length + ")" },
            { value: "direct", label: "Direct setup" },
          ]}/>
          <p>{tab === "direct" ? "For a client without plugins, use one of these settings from the complete kit. Choose one installation method per server."
            : tab === "skills" ? "Read the instructions your assistant receives. Skills can guide use. Permissions still come from Accounts."
            : "Inspect the manifest and server settings before installing. The archive contains " + included.length + " files including instructions, notices and assets."}</p>
          <select aria-label="Choose a file" className="orbit-field" value={file} onChange={e => pick(e.target.value)}>
            {options.map(name => <option key={name} value={name}>{shown(name)}</option>)}
          </select>
          {tab === "direct" && <p>{direct.find(([path]) => path === file)?.[2]}</p>}
          {ticketed && <p className="package-warning">Use a separate client with guarded mode. Confirm all four guarded tools before reading. Client settings alone cannot enforce tickets.</p>}
          {typeof contents === "string" && <>
            <div className="package-filename"><FileCode2 size={15}/><code>{tab === "direct" ? file : file.slice(prefix.length)}</code></div>
            <pre tabIndex={0} ref={text} aria-label="File contents">{contents}</pre>
            <footer>
              <Copy label={tab === "skills" ? "Copy skill" : "Copy settings"} text={contents}/>
              {tab === "direct" && <Save key={file} file={file} value={contents} slug={slug}/>}
            </footer>
          </>}
        </>}
    </div>
  </dialog>;
}
