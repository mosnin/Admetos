import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, FileText, FolderLock } from "lucide-react";
import { Link } from "react-router";
import { SpinnerNoMargin } from "../apollo/components/Spinner";
import { Overlay } from "../components/overlay";
import { useClient } from "../lib/data";
import { ISSUER } from "../lib/links";
import { uploadFile } from "../lib/upload";
import { useShell } from "../shell";
import { roomFor } from "./catalog";
import { ProductDestination, type Draft, type SetupLinkProps } from "./destination";
import "./workspace.css";

function SetupLink({ query, ...rest }: SetupLinkProps) {
  return <Link to={"/mcp" + query} {...rest}/>;
}

type Transfer = Draft & { handle?: string; urn?: string };

function SaveToDrive({ name: suggested, text }: Draft) {
  const [title, rename] = useState(suggested.replace(/\.txt$/i, ""));
  const stem = title.trim().replace(/\.txt$/i, "").trim();
  const name = stem + ".txt";
  const valid = !!stem && !/[/\\\u0000-\u001f\u007f]/.test(stem);
  const { viewer } = useShell();
  const client = useClient();
  const [open, review] = useState(false);
  const [pending, busy] = useState(false);
  const [problem, warn] = useState("");
  const active = useRef(false);
  const [previous, remember] = useState<Transfer | null>(null);
  if (!viewer) return null;
  const { workspace, person } = viewer;
  const place = workspace.personal ? "Personal Drive" : "Drive · Only me";
  const current = previous?.text === text && previous.name === name ? previous : null;
  const link = current?.urn && "/drive?" + new URLSearchParams({ item: current.urn, ...(workspace.personal ? {} : { space: "private" }) });
  async function save() {
    if (active.current || link || !valid) return;
    active.current = true;
    busy(true);
    warn("");
    try {
      const live = await client.viewer();
      if (live.person.id !== person.id || live.workspace.id !== workspace.id || live.workspace.personal !== workspace.personal) {
        warn("The signed-in account or workspace changed. Save a local copy and reopen the correct workspace.");
        return;
      }
      const file = new File([text], name, { type: "text/plain" });
      // Only me in a team workspace. Drive maps this to the owner's own space in personal accounts.
      // Retry only this exact draft through its original upload handle.
      const result = await uploadFile(client, file, { folder: null, space: "private" }, {
        handle: current?.handle, onHandle: handle => remember({ name, text, handle }),
      });
      remember({ name, text, urn: result.urn });
      review(false);
    } catch {
      warn("Drive couldn’t confirm the save. Check your files or retry this upload. You can still save the text on this device.");
    } finally {
      active.current = false;
      busy(false);
    }
  }
  return <div className="draft-drive">
    {link ? <div role="status">
      <span><Check size={16}/>Saved in {place}</span>
      <Link to={link}>Open file<ChevronRight size={15}/></Link>
    </div> : <>
      <button type="button" className="orbit-button" data-variant="outline" onClick={() => { warn(""); review(true); }}>
        <FolderLock size={16}/>Save to Drive
      </button>
      <Overlay open={open} title="Save a private copy" onClose={() => { if (!pending) review(false); }} footer={<>
        <button className="orbit-button" type="button" data-variant="ghost" disabled={pending} onClick={() => review(false)}>Cancel</button>
        <button className="orbit-button" type="button" disabled={pending || !valid} onClick={save}>
          {pending ? <><SpinnerNoMargin/>Saving</> : current?.handle ? "Retry upload" : "Save private file"}
        </button>
      </>}>
        <div className="draft-review">
          <div><FolderLock size={19}/><div><strong>{workspace.name}</strong><small>{workspace.slug} · {place}</small></div></div>
          <p>This saves the text below as a new file for {person.name}. No one else receives a link. This won’t update the other product.</p>
          <label className="draft-title"><span><FileText size={15}/>File name</span>
            <span><input className="orbit-field" maxLength={180} disabled={pending || !!current?.handle}
              value={title} onChange={e => rename(e.target.value)} autoComplete="off" aria-invalid={!valid || undefined}/>
              {!title.trim().toLowerCase().endsWith(".txt") && <span>.txt</span>}</span>
          </label>
          {!valid && <p role="alert">Enter a name without slashes or control characters.</p>}
          <pre tabIndex={0}>{text}</pre>
          {problem && <p role="alert">{problem}</p>}
        </div>
      </Overlay>
    </>}
  </div>;
}

export function WorkspaceProduct({ id }: { id: string }) {
  const { viewer, setup } = useShell();
  const Room = useMemo(() => {
    const load = roomFor(id);
    return load && lazy(async () => ({ default: await load() }));
  }, [id]);
  if (!Room || !viewer || !setup) return null;
  const access = (setup.issuer || ISSUER) + "/connect?" + new URLSearchParams({ org: viewer.workspace.slug });
  return <ProductDestination.Provider value={{
    workspace: true, access, SetupLink, Save: setup.driveEnabled === false ? undefined : SaveToDrive,
  }}>
    <div className="product-room workspace-product" key={JSON.stringify([viewer.workspace.id,viewer.person.id,id])}>
      <Suspense fallback={<SpinnerNoMargin/>}><Room/></Suspense>
    </div>
  </ProductDestination.Provider>;
}
