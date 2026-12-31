import { Link, useParams, useSearchParams } from "react-router";
import { ArrowUpRight, ChevronRight, ClipboardCheck, FileClock, KeyRound, ScrollText, ShieldCheck, Unplug, UsersRound } from "lucide-react";
import { PageHead } from "../components/data";
import { ISSUER, accountsUrl } from "../lib/links";
import { useShell } from "../shell";

export function GovernancePage() {
  const { viewer, setup } = useShell();
  const [params] = useSearchParams();
  const { section } = useParams();
  if (!viewer || !setup) return null;
  const ws = viewer.workspace;
  const manager = ws.role !== "member";
  const issuer = setup.issuer || ISSUER;
  const org = "?org=" + encodeURIComponent(ws.slug);
  const selected = params.get("approval");
  const handle = selected && /^[A-Za-z0-9._~-]{1,128}$/.test(selected) && selected !== "." && selected !== ".." ? selected : "";
  const approvals = accountsUrl(ws, "approvals", issuer);
  const review = handle ? approvals + "/" + encodeURIComponent(handle) : approvals;
  const audit = accountsUrl(ws, "audit", issuer);
  const autonomy = accountsUrl(ws, "autonomy", issuer);
  const authority = issuer + "/mcp-permissions" + org;
  const history = manager && section === "audit";
  const agents = manager && (section === "mandates" || section === "policies");
  return <>
    <PageHead title="Approvals & access"/>
    <div className="panel-scroll">
      <div className="page">
        <div className="view-title"><h1>Approvals & access</h1>
          <p>{ws.name} · Check the exact action, requester and scope in Accounts before making a decision.</p>
        </div>
        <section className="review-focus">
          <ClipboardCheck size={30}/>
          <div><h2>{history ? "Workspace audit log" : agents ? "Agent permissions" : handle ? "Review this request" : "Approval queue"}</h2>
            <p>{history ? "Review changes and administrative actions." : agents ? "Select an agent to limit how it uses your apps."
              : setup.services?.approvals ? "Open held actions and recent outcomes for this workspace."
              : "The approval queue is unavailable here. You can still review permissions."}</p></div>
          {history || agents || setup.services?.approvals
            ? <a className="orbit-button" href={history ? audit : agents ? authority : review}>
                {history ? "Review changes" : agents ? "Review agents" : "Open approvals"}<ArrowUpRight/></a>
            : <a className="orbit-button" href={authority}>Permissions<ArrowUpRight/></a>}
        </section>
        <div className="desk-sections">
          <section className="desk-surface">
            <header><h2>Assistant access</h2></header>
            <Link to="/mcp?view=tools" className="desk-item"><ScrollText/><span>Choose reads<small>Prepare the smallest set of tools for a task.</small></span><ChevronRight/></Link>
            <a href={authority} className="desk-item"><ShieldCheck/><span>Edit permissions<small>Choose apps, tools, inputs and expiration.</small></span><ArrowUpRight/></a>
            <a href={issuer + "/mcp-permissions/connections" + org} className="desk-item"><Unplug/><span>Review or disconnect a client</span><ArrowUpRight/></a>
            <a href={issuer + "/mcp-keys"} className="desk-item"><KeyRound/><span>Personal access keys</span><ArrowUpRight/></a>
          </section>
          <section className="desk-surface">
            <header><h2>Workspace controls</h2></header>
            {manager && <>
              <a href={issuer + "/mcp-clients" + org} className="desk-item"><ShieldCheck/><span>Client rules</span><ArrowUpRight/></a>
              {setup.services?.approvals && <a href={autonomy} className="desk-item"><ClipboardCheck/><span>Decisions and autonomy</span><ArrowUpRight/></a>}
              <a href={audit} className="desk-item"><FileClock/><span>Audit log</span><ArrowUpRight/></a>
            </>}
            <Link to="/apps" className="desk-item"><ScrollText/><span>Installed apps</span><ChevronRight/></Link>
            {!ws.personal && <Link to="/org" className="desk-item"><UsersRound/><span>Members and teams</span><ChevronRight/></Link>}
          </section>
        </div>
      </div>
    </div>
  </>;
}
