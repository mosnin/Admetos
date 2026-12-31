import { useRef, useState, type FormEvent } from "react";
import { ArrowRight, ArrowUpRight, BadgeCheck, Boxes, ChevronRight, CircleCheck, UserRoundPlus } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import LabelInput from "../apollo/bencho/label-input";
import type { SetupInput, SetupState } from "../client/types";
import { ClientError } from "../client/port";
import { ColourPicker, Orb } from "../components/agent";
import { PageHead } from "../components/data";
import Switch from "../apollo/bencho/liq-toggle";
import { intentKey, useClient, useOnline, useRefresh } from "../lib/data";
import { accountsUrl } from "../lib/links";
import { useShell } from "../lib/shell-context";

export function WelcomePage() {
  const { viewer, setup } = useShell();
  const [params] = useSearchParams();
  if (!setup || !viewer) return null;
  return <>
    <PageHead title="Workspace setup"/>
    <div className="panel-scroll">
      <div className="page setup-page">
        <Setup initial={setup} startAgent={params.get("step") === "agent"}/>
      </div>
    </div>
  </>;
}

function Setup({ initial, startAgent }: { initial: SetupState; startAgent: boolean }) {
  const { viewer, setup } = useShell();
  const client = useClient();
  const refresh = useRefresh();
  const online = useOnline();
  const [name, setName] = useState(initial.workspaceName);
  const [create, setCreate] = useState(startAgent && !initial.agent);
  const [agent, setAgent] = useState("");
  const [color, setColor] = useState(0);
  const [emails, setEmails] = useState("");
  const [review, setReview] = useState(false);
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SetupState>();
  const retry = useRef<{ body: string; key: string } | null>(null);
  if (!viewer || !setup) return null;
  const ws = viewer.workspace;
  const manage = accountsUrl(ws, "members", setup.issuer);
  const hasAgent = !!setup.agent;
  const add = create && !hasAgent;
  const invites = ws.personal ? [] : Array.from(new Set(emails.trim().toLowerCase().split(/[\s,;]+/).filter(Boolean)));
  const drawing = setup.agent ?? { id: "preview", name: agent.trim() || "New agent", orb: color };
  const input: SetupInput = {
    workspaceName: name.trim(), agent: add ? { name: agent.trim(), orb: color } : null,
    products: [], client: setup.client, invites,
  };
  const changed = initial.workspaceName !== setup.workspaceName || (create && !initial.agent && hasAgent);
  const disabled = !online || busy || !name.trim() || (add && !agent.trim()) || changed;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (disabled) return;
    if (invites.length > 20) return setIssue("Add at most 20 addresses at a time.");
    const invalid = invites.find(x => x.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
    if (invalid) return setIssue("Check this email address — " + invalid);
    setIssue("");
    if (!review) return setReview(true);
    const body = JSON.stringify(input);
    if (retry.current?.body !== body) retry.current = { body, key: intentKey() };
    setBusy(true);
    try {
      const result = await client.saveSetup(input, retry.current.key);
      setDone(result.state);
      refresh();
    } catch (e) {
      setIssue(e instanceof ClientError && e.code === "forbidden"
        ? "Only an owner or admin can save workspace setup."
        : e instanceof ClientError && e.code === "invalid"
          ? "Check the workspace name, agent name and email addresses."
          : "We couldn’t confirm every change. Check your workspace before retrying the same request.");
    } finally { setBusy(false); }
  }

  if (done) return <div className="setup-saved">
    <CircleCheck size={42} strokeWidth={1.4}/>
    <div className="view-title"><h1>{done.workspaceName} is ready</h1>
      <p>Connect an assistant or open your workspace. You’ll review each new app’s permissions before installing it.</p></div>
    <section className="desk-surface">
      {done.agent && <Link to={"/agents/" + encodeURIComponent(done.agent.id)} className="desk-item">
        <Orb agent={done.agent} size={32}/><span>{done.agent.name}<small>Review agent access</small></span><ChevronRight/></Link>}
      {!ws.personal && <a href={manage} className="desk-item">
        <UserRoundPlus/><span>People<small>{done.invited} pending invitations</small></span><ArrowUpRight/></a>}
      <Link to="/apps" className="desk-item"><Boxes/><span>Browse apps</span><ChevronRight/></Link>
      <Link to="/mcp" className="desk-item"><BadgeCheck/><span>Connect an assistant</span><ChevronRight/></Link>
    </section>
    <Link className="orbit-button" to="/">Go to workspace<ArrowRight/></Link>
  </div>;

  return <form className="setup-form" onSubmit={submit}>
    <div className="view-title"><h1>{review ? "Review changes" : initial.done ? "Workspace setup" : "Make this workspace yours"}</h1>
      <p>{review ? "Confirm what will change in " + ws.name + "." : "Start with a name. You can add apps and connect assistants after setup."}</p>
    </div>
    <fieldset disabled={busy}>
      {review ? <section className="desk-surface">
        <header><h2>Workspace name</h2></header>
        <p>{name.trim()}</p>
        {add && <div className="desk-item"><Orb agent={drawing} size={40}/><span>Register {agent.trim()}<small>Tool permissions are managed separately.</small></span></div>}
        {invites.length > 0 && <>
          <header><h2>Invite as members</h2><small>{invites.length}</small></header>
          {invites.map(address => <div className="desk-item" key={address}><UserRoundPlus/><span>{address}</span></div>)}
        </>}
      </section> : <>
        <LabelInput name="workspaceName" value={name} label="Workspace name" onChange={setName}
          required autoComplete="organization" maxLength={60}/>
        <section className="desk-surface">
          <header><h2>{hasAgent ? "First agent" : "Register an agent"}</h2>
            {!hasAgent && <Switch label="Register an agent" checked={create} onChange={setCreate}/>}</header>
          {setup.agent ? <Link to={"/agents/" + encodeURIComponent(setup.agent.id)} className="desk-item">
            <Orb agent={setup.agent} size={32}/><span>{setup.agent.name}</span><ChevronRight/></Link> :
            <p>Give your agent an identity here. Choose its permissions separately in Accounts.</p>}
          {add && <div className="setup-identity">
            <div><Orb agent={drawing} size={52}/><LabelInput label="Agent name" required value={agent}
              onChange={setAgent} maxLength={40} autoComplete="off"/></div>
            <ColourPicker agent={drawing} onPick={setColor} label="Identity color"/>
          </div>}
        </section>
        {!ws.personal && <label className="setup-invites">
          Invite teammates <small>Optional</small>
          <textarea className="orbit-field" name="invites" rows={3} value={emails} autoCapitalize="none"
            maxLength={5200} onChange={e => setEmails(e.target.value)} placeholder="One email per line"/>
          <span>Invite up to 20 people as members. You’ll review before sending.</span>
        </label>}
      </>}
    </fieldset>
    {changed && <p role="alert">This workspace changed. <a className="orbit-link" href="/welcome">Reload to review.</a></p>}
    {issue && <p role="alert">{issue}</p>}
    <div className="setup-actions">
      {review ? <button type="button" disabled={busy} className="orbit-button" data-variant="ghost"
        onClick={() => { setReview(false); setIssue(""); }}>Back</button>
        : <Link to="/" className="orbit-button" data-variant="ghost">Cancel</Link>}
      <button type="submit" disabled={disabled} className="orbit-button">
        {busy ? "Saving…" : review ? invites.length ? "Save & send invites" : "Save workspace" : "Review changes"}<ArrowRight/>
      </button>
    </div>
  </form>;
}
