import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine, ArrowRight, ArrowUpRight, Boxes, Check, ChevronDown,
  CircleAlert, Fingerprint, Link2, LockKeyhole, PackageOpen, Settings2, ShieldCheck,
} from "lucide-react";
import mark from "../../../accounts/public/brand-mark-96.png";
import { Access, permissionsUrl } from "./Access";
import OrbitChecklist from "./bencho/checklist";
import LabelInput from "./bencho/label-input";
import { SegmentedControl } from "./components/SegmentedControl";
import { Copy } from "./components/Copy";
import { accountOrigin, appOrigin, gateway, hosts, initialHost, products, slugPattern, type Host, type Profile } from "./clients";
import "./connect.css";

const PackageContents = lazy(() => import("./PackageContents"));
const TaskGuide = lazy(() => import("./TaskGuide"));
const ToolPicker = lazy(() => import("./ToolPicker"));
type Workspace = { slug: string; name: string; role: "member" | "admin" | "owner" };
type Destination = { base: string; issuer: string };
type Props = { provider?: string | null; tool?: string | null; offline?: boolean; initialGuides?: string[]; initialProfile?: string | null; installed?: string[]; task?: string | null; target?: Destination; workspace?: Workspace; client?: string | null; entry?: string | null; app?: string | null };
type Tab = "install" | "tasks" | "tools" | "access";
const sections = [
  ["install", "Set up"], ["tasks", "Tasks"], ["tools", "Tools"], ["access", "Access"],
] as const;

function HostIcon({ host }: { host: Host }) {
  return host.mark
    ? <img data-client={host.id} src={host.mark} width={24} height={24} alt=""/>
    : <Boxes size={24} strokeWidth={1.65} aria-hidden/>;
}

function Step({ number, children }: { number: number; children: React.ReactNode }) {
  return <h3 className="connect-step"><span aria-hidden>{number}</span>{children}</h3>;
}

function Download({ host, slug, profile, product, target }: {
  target: Destination; host: Host; slug: string; profile: Profile; product: string[];
}) {
  const [inspect, look] = useState(false);
  const [state, setState] = useState<"idle" | "building" | "error">("idle");
  const [result, finish] = useState<{ url: string; digest: string; filename: string }>();
  const attached = useRef(false);
  const objectUrl = useRef("");
  useEffect(() => {
    attached.current = true;
    return () => {
      attached.current = false;
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    };
  }, []);
  async function download() {
    if (!slug || state === "building") return;
    setState("building");
    try {
      const { buildPackage } = await import("./installer.mjs");
      const { blob, digest, filename } = await buildPackage({ workspace: slug, client: host.id, profile, product, ...target });
      if (!attached.current) return;
      const url = URL.createObjectURL(blob);
      objectUrl.current = url;
      finish({ url, digest, filename });
      setState("idle");
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
    } catch {
      if (attached.current) setState("error");
    }
  }
  const label = host.id === "kit" ? "Download complete kit" : "Download " + host.title + " ZIP";
  return <div className="connect-download">
    {result
      ? <a className="orbit-button" href={result.url} download={result.filename}><ArrowDownToLine/>Download again</a>
      : <button type="button" className="orbit-button" onClick={download}
          disabled={!slug || state === "building"} aria-describedby="package-note">
          <ArrowDownToLine/>{state === "building" ? "Preparing ZIP…" : label}
        </button>}
    <p id="package-note">{slug
      ? "Built in this browser. Contains no password or access key."
      : "Enter your workspace to prepare a package."}</p>
    {slug && <button type="button" className="orbit-link inspect-package" onClick={() => look(true)}>
      <PackageOpen size={15}/>View files and skills
    </button>}
    {inspect && <Suspense fallback={<p role="status">Opening package…</p>}>
      <PackageContents host={host} slug={slug} profile={profile} target={target} product={product} close={() => look(false)}/>
    </Suspense>}
    {state === "error" && <p role="alert"><CircleAlert size={15}/> Couldn’t prepare this package. Reload over HTTPS or use the server address directly.</p>}
    {result && <details>
      <summary><Fingerprint size={15}/>Package ready<ChevronDown size={14}/></summary>
      <p role="status">{result.filename}</p>
      <small>Compare the SHA-256 digest with an independent copy of this release.</small>
      <code>{result.digest}</code>
      <Copy text={result.digest} label="Copy SHA-256"/>
    </details>}
  </div>;
}

function PackagePreview({ host, slug, profile, product, target }: {
  target: Destination; host: Host; slug: string; profile: Profile; product: string[];
}) {
  const address = target.base + "/" + slug;
  const ticketed = profile === "ticketed";
  return <section className="connect-preview" aria-label="Your package">
    <div className="connect-art" aria-hidden>
      <span className="connect-rings"/>
      <span className="connect-node"><img src={mark} width={50} height={50} alt=""/></span>
      <span className="connect-bridge"><Link2 size={18}/></span>
      <span className="connect-node" key={host.id}><HostIcon host={host}/></span>
    </div>
    <div className="connect-preview-body">
      <div className="connect-overline">Admetos for {host.title}</div>
      <h3>{ticketed ? "One-time reads" : "Workspace connection"}</h3>
      <p>{ticketed ? "One skill for approved ticket reads. Requires guarded mode in your workspace."
        : (7 + product.length) + " skills for discovery, approvals and recovery. You choose permissions in Accounts."}</p>
      <div className="connect-address">
        <label htmlFor="connection-address">MCP server address</label>
        <div className="connect-copy">
          <input id="connection-address" readOnly value={slug ? address : ""} placeholder="Waiting for workspace"
            onFocus={e => e.currentTarget.select()}/>
          {slug && <Copy text={address} label="Copy server address" compact/>}
        </div>
      </div>
      <Download target={target} key={JSON.stringify([host.id, slug, profile, product, target])}
        host={host} slug={slug} product={product} profile={profile}/>
    </div>
  </section>;
}

function Verify({ profile, slug, issuer }: { issuer: string; profile: Profile; slug: string }) {
  const ticketed = profile === "ticketed";
  const text = ticketed
    ? "Check my Admetos ticket connection without opening records. Confirm the four guarded tools and stop if the menu is different."
    : "Show me the apps visible in my Admetos workspace. Use admetos_search with no filters. Flag anything unavailable. Don’t open records or make changes.";
  return <section className="connect-verify">
    <Step number={4}>Verify in your assistant</Step>
    <p>{ticketed
      ? "Ask your administrator to confirm guarded mode. Use an isolated client. Approve only the exact personal reads and arguments. A lost response can spend a ticket."
      : "Sign in through Accounts. Check the workspace and callback, then allow the smallest set of tools you need."}</p>
    <blockquote>{text}<Copy text={text} label="Copy first prompt"/></blockquote>
    <p>Check the answer against <a href={permissionsUrl(slug, issuer)} referrerPolicy="no-referrer">your permissions</a>. A download alone gives the assistant no access.</p>
    {slug && <OrbitChecklist labels={[
      "I confirmed the server and workspace.",
      "I checked the callback and permissions.",
      ticketed ? "I saw only the four guarded tools." : "I compared the tool list with Accounts.",
    ]}/>}
  </section>;
}

export function ConnectCenter({ workspace, client, entry, app, task, tool, provider, installed, offline = false, initialGuides = [], initialProfile, target = { base: gateway.slice(0, -1), issuer: accountOrigin } }: Props) {
  const [tab, chooseTab] = useState<Tab>(entry === "tasks" || entry === "tools" || entry === "access" ? entry : "install");
  const [host, chooseHost] = useState<Host>(() => initialHost(client ?? null));
  const [profile, chooseProfile] = useState<Profile>(initialProfile === "ticketed" ? "ticketed" : "standard");
  const [guides, changeGuides] = useState<string[]>(() => products.map(([id]) => id).filter(id => initialGuides.includes(id)));
  const [entered, setEntered] = useState("");
  const [touched, touch] = useState(false);
  const [browsed, browse] = useState(tab === "tools");
  const [planned, plan] = useState(tab === "tasks");
  const [adding, add] = useState<string[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  function show(next: Tab) {
    if (next === "tasks") plan(true);
    if (next === "tools") browse(true);
    chooseTab(next);
  }
  function configure(ids: string[]) {
    const chosen = products.filter(([id]) => ids.includes(id));
    changeGuides(old => [...new Set([...old, ...chosen.map(([id]) => id)])]);
    add(chosen.map(([,name]) => name));
    show("install");
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }
  const raw = workspace?.slug ?? entered.trim();
  const slug = slugPattern.test(raw) ? raw : "";
  const invalid = touched && raw.length > 0 && !slug;
  const admin = workspace?.role === "owner" || workspace?.role === "admin";
  const product = profile === "ticketed" ? [] : guides;
  // Carry only known display and packaging choices through workspace sign-in.
  // A read selection, prompt, credential or arbitrary endpoint never belongs here.
  const selection = new URLSearchParams({ client: host.id, view: tab, profile });
  if (slug) selection.set("workspace", slug);
  for (const id of product) selection.append("guide", id);
  function inWorkspace(fields: Record<string, string> = {}) {
    const choice = new URLSearchParams(selection);
    for (const [key, value] of Object.entries(fields)) choice.set(key, value);
    const next = "/mcp?" + choice;
    return appOrigin + (slug
      ? "/auth/login?" + new URLSearchParams({ org: slug, return_to: next })
      : next);
  }
  const signin = inWorkspace();
  return <div className="connect-center">
    <header className="connect-heading">
      <div>
        <h1 ref={heading} tabIndex={-1}>Connect your assistant</h1>
        <p>{workspace ? "Use one MCP address for the apps in " + workspace.name + "." :
          "Bring your Admetos apps into the assistant you already use."}</p>
      </div>
      <SegmentedControl<Tab> label="Connection options" value={tab} onChange={show}
        options={sections.map(([value, label]) => ({ value, label }))}/>
    </header>
    {tab === "install" && adding.length > 0 && profile === "standard" &&
      <p role="status" className="task-added"><Check size={16}/> Guides selected for {adding.join(" and ")}. Review them in Package options.</p>}
    <div hidden={tab !== "install"} className="connect-columns">
      <div className="connect-setup">
        <section>
          <Step number={1}>Choose your workspace</Step>
          {workspace ?
            <div className="connect-workspace">
              <img src={mark} alt="" width={32} height={32}/>
              <div><strong>{workspace.name}</strong><small>{workspace.slug}</small></div>
              <LockKeyhole size={16} aria-label="Signed-in workspace"/>
            </div> :
            <div className="connect-input">
              <LabelInput label="Workspace slug" value={entered} autoComplete="off" name="workspace"
                maxLength={40} autoCorrect="off" spellCheck={false} autoCapitalize="none" aria-invalid={invalid}
                aria-describedby="workspace-hint" onChange={v => setEntered(v.toLowerCase())} onBlur={() => touch(true)}/>
              <a className="orbit-button" data-variant="outline" href={signin} referrerPolicy="no-referrer">Use my account<ArrowUpRight/></a>
            </div>}
          {!workspace && <p id="workspace-hint" role={invalid ? "alert" : undefined}>
            {invalid ? "Use 2–40 letters, digits or hyphens. Start with a letter and end with a letter or digit." :
            "Enter the short name from your workspace URL, such as northwind. Never enter a key."}
          </p>}
        </section>
        <section>
          <Step number={2}>Pick an assistant</Step>
          <div className="connect-hosts" role="group" aria-label="Assistant">
            {hosts.map(item => <button type="button" key={item.id} aria-pressed={item === host} onClick={() => chooseHost(item)}>
              <HostIcon host={item}/>
              <span>{item.title}<small>{item.kind}</small></span>
              {item === host && <Check size={14} aria-hidden/>}
            </button>)}
          </div>
          <details className="connect-settings" open={initialProfile === "ticketed" || !!initialGuides.length || undefined}>
            <summary><Settings2 size={16}/>Package options
              <small>{profile === "ticketed" ? "Ticketed" : guides.length ? guides.length + " guides" : "Standard"}</small><ChevronDown size={14}/>
            </summary>
            <div className="orbit-segments" role="group" aria-label="Package profile">
              <button type="button" onClick={() => chooseProfile("standard")} aria-pressed={profile === "standard"}>Standard</button>
              <button type="button" onClick={() => chooseProfile("ticketed")} aria-pressed={profile === "ticketed"}>One-time reads</button>
            </div>
            {profile === "ticketed"
              ? <p>Use only with a workspace prepared for guarded tickets. The package includes one read skill. It excludes product guides and change instructions.</p>
              : <fieldset><legend>Optional app guides</legend><p>Add guidance for installed apps. This doesn’t change permissions.</p>
                <div className="connect-guides">{products.map(([id, name]) =>
                  <label key={id}><input type="checkbox" checked={guides.includes(id)}
                    onChange={e => { add([]); changeGuides(e.target.checked ? [...guides, id] : guides.filter(g => g !== id)); }}/>{name}</label>)}</div>
              </fieldset>}
          </details>
        </section>
        <aside className="connect-aside">
          <PackagePreview target={target} host={host} slug={slug} product={product} profile={profile}/>
          <Access issuer={target.issuer} slug={slug} compact/>
        </aside>
        <section>
          <Step number={3}>{host.id === "kit" ? "Install one client" : "Set up " + host.title}</Step>
          <p>{host.how}</p>
          {"command" in host && <div className="connect-copy"><code>{host.command}</code><Copy text={host.command} label="Copy command" compact/></div>}
          <p>{host.check}</p>
        </section>
        <Verify key={JSON.stringify([host.id, slug, profile, product, target])} issuer={target.issuer} profile={profile} slug={slug}/>
        {!offline && target.issuer === accountOrigin && target.base.replace(/\/$/, "") + "/" === gateway && <details className="connect-settings">
          <summary><PackageOpen size={16}/>Offline setup and verification<ChevronDown size={14}/></summary>
          <p>Open the downloaded file in a browser to build packages, plan tasks or use the twelve product actions offline. Sign-in and authorization still require a connection.</p>
          <a className="orbit-link" download="admetos-connect.html" referrerPolicy="no-referrer"
            href={(workspace ? "https://admetos.org" : "") + "/connect/admetos-connect.html"}>
            <ArrowDownToLine size={15}/>Save Connect for offline use
          </a>
          <p>For administrators, the toolkit also compares ZIPs and reviews receipts on your device.</p>
          <a className="orbit-link" download="admetos-toolkit.html" referrerPolicy="no-referrer"
            href={(workspace ? "https://admetos.org" : "") + "/connect/admetos-toolkit.html"}>
            <ArrowDownToLine size={15}/>Download offline toolkit
          </a>
        </details>}
      </div>

    </div>
    {planned && <div hidden={tab !== "tasks"}>
      <Suspense fallback={<p role="status">Opening tasks…</p>}>
        <TaskGuide issuer={target.issuer} slug={slug} role={workspace?.role} initial={task} installed={installed}
          ticketed={profile === "ticketed"} configure={configure}
          {...(!workspace && { workspaceUrl: (id: string) => inWorkspace({ view: "tasks", task: id }) })}/>
      </Suspense>
    </div>}
    {browsed && <div hidden={tab !== "tools"}>
      <Suspense fallback={<p role="status">Opening the tool directory…</p>}>
        <ToolPicker key={slug} provider={provider} ticketed={profile === "ticketed"}
          {...(!workspace && { workspaceUrl: (app: string, tool: string) => inWorkspace({ view: "tools", app, tool }) })}
          initialTool={tool} installed={installed} issuer={target.issuer} slug={slug} role={workspace?.role} initialApp={app}/>
      </Suspense>
    </div>}
    <div hidden={tab !== "access"} className="connect-columns">
      <Access issuer={target.issuer} slug={slug} admin={admin}/>
      <aside className="connect-explainer">
        <ShieldCheck size={26}/>
        <h3>Start with one task</h3>
        <p>See the reads your task needs. Review the scope, workspace and client in Accounts before you save.</p>
        <button type="button" className="orbit-button" data-variant="secondary" onClick={() => show("tasks")}>
          Explore tasks<ArrowRight/>
        </button>
        <PackageOpen size={26}/>
        <h3>Already installed?</h3>
        <p>After a permissions change, refresh the assistant’s tool list. Disconnect old clients and revoke any separate keys.</p>
        {!workspace && <a href={signin} referrerPolicy="no-referrer" className="orbit-link">Open your workspace<ArrowUpRight size={14}/></a>}
      </aside>
    </div>
    {!offline && <p className="connect-help">
      <a href={(workspace ? "https://admetos.org" : "") + "/docs/#" + (profile === "ticketed" ? "tickets" : tab === "install" ? "setup" : "access")}
        rel="noopener noreferrer" referrerPolicy="no-referrer" target="_blank">Setup and permission help<ArrowUpRight size={15}/></a>
    </p>}
  </div>;
}
