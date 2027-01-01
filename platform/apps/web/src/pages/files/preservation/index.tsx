import { ChevronRight as JigChevronRight, Lock as JigLock } from "@orbit/core/icons";
import { RowAction } from "../../../components/actions";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import type { HoldCase, HoldIndex } from "@admetos/contracts";
import { ClientError } from "../../../client/port";
import { Button, Modal } from "../../../components/ui";
import { useClient, useResource } from "../../../lib/data";
import { useShell } from "../../../lib/shell-context";
import { Choose } from "./choose";
import { CasesLog, Evidence } from "./review";
import { Permissions, Decisions } from "./manage";
import { Context, Pages, closed, stamp } from "./tools";
import "./panel.css";
type Screen = "list" | "new" | "details" | "add" | "rights" | "search" | "audit";
function describe(e: unknown) {
  if (e instanceof ClientError) {
    if (e.code === "conflict") return "Check the case reference and refresh. A file, the case or a permission may have changed.";
    if (e.code === "forbidden" || e.code === "not_found")
      return "Check your verified email, manager role, export rules and active case permissions.";
    if (e.code === "too_large") return "Choose a smaller group. Export originals over 2 GiB one at a time.";
    if (e.code === "invalid") return "Check the dates and case reference, then try again.";
  }
  return "Couldn’t complete this step. Check your connection and refresh the list.";
}
export default function Preservation({ close, refresh }: { close: () => void; refresh: () => void }) {
  const { viewer } = useShell(),
    client = useClient();
  const actor = { workspace: viewer?.workspace.id ?? "", person: viewer?.person.id ?? "" };
  const directory = useResource("members", (c) => c.members(), "fresh");
  const people = directory.data?.members.filter((m) => !m.invited) ?? [];
  const name = (id: string) => (id === actor.person ? "You" : (people.find((m) => m.id === id)?.name ?? id));
  const [data, set] = useState<HoldIndex>(),
    [active, open] = useState<HoldCase>(),
    [screen, screenTo] = useState<Screen>("list"),
    [offset, page] = useState(0);
  const [busy, wait] = useState(false),
    [message, tell] = useState(""),
    [error, fail] = useState("");
  const [epoch, tick] = useState(Date.now);
  const top = useRef<HTMLDivElement>(null);
  const owner = data?.owner ?? false;
  const view = (next: Screen) => {
    screenTo(next);
    fail("");
    tell("");
  };
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    wait(true);
    fail("");
    tell("");
    try {
      await action();
    } catch (e) {
      fail(describe(e));
    } finally {
      wait(false);
    }
  };
  const list = (n = 0) =>
    void run(async () => {
      const result = await client.files({ op: "caseList", actor, skip: n });
      set(result);
      page(n);
      open(undefined);
      view("list");
    });
  const updated = (h: HoldCase, note: string) => {
    refresh();
    open(h);
    view("details");
    tell(note);
  };
  const loadList = useEffectEvent(() => list());
  useEffect(() => {
    let mounted = true;
    void Promise.resolve().then(() => { if (mounted) void loadList(); });
    return () => { mounted = false; };
  }, [actor.workspace, actor.person, client]);
  useEffect(() => {
    const dialog = top.current?.closest("dialog");
    if (dialog) dialog.scrollTop = 0;
    top.current?.focus({ preventScroll: true });
  }, [screen, error]);
  const past = active && closed(active);
  const grant = active?.grants.find((r) => r.user === actor.person);
  useEffect(() => {
    const expirations = [active?.until, grant?.expires, active?.request?.expires].flatMap((v) =>
      v && Date.parse(v) > Date.now() ? [Date.parse(v)] : [],
    );
    if (expirations.length === 0) return;
    const timer = setTimeout(() => tick(Date.now()), Math.min(2147483000, Math.min(...expirations) - Date.now() + 50));
    return () => clearTimeout(timer);
  }, [active, grant, epoch]);
  const current = !!grant && Date.parse(grant.expires) > epoch && !past;
  const back = () => (active && screen !== "details" ? view("details") : list());
  return (
    <Context.Provider value={{ actor, owner, people, busy, name, run, updated }}>
      <Modal
        title="Preservation"
        open
        wide
        onClose={close}
        footer={
          <>
            {screen === "list" ? (
              <Button disabled={busy} onClick={() => list(offset)}>
                Refresh cases
              </Button>
            ) : (
              <Button disabled={busy} onClick={back}>
                {screen === "details" ? "All cases" : "Back"}
              </Button>
            )}
            <Button onClick={close}>Done</Button>
          </>
        }
      >
        <div className="files-cases" aria-busy={busy} ref={top} tabIndex={-1}>
          <div className="files-case-heading">
            <JigLock aria-hidden />
            <span>
              {viewer?.workspace.name} · {viewer?.person.email}
            </span>
          </div>
          {error && <p role="alert">{error}</p>}
          {message && <p role="status">{message}</p>}
          {!data && busy && <p role="status">Checking case permissions…</p>}
          {data && !data.enabled && (
            <section>
              <h3>Preservation is off</h3>
              <p>
                For managed workspaces, an operator can enable fixed-term holds after reviewing the organization’s retention and closure
                requirements. Regular version history and Trash still apply.
              </p>
            </section>
          )}
          {data?.enabled && screen === "list" && (
            <>
              <div className="files-case-bar">
                <h3>Cases</h3>
                {owner && (
                  <Button variant="primary" onClick={() => view("new")}>
                    New hold
                  </Button>
                )}
              </div>
              <p>
                {owner
                  ? "Hold all available and future versions of selected shared files. Give review and export access to a different manager."
                  : "You can review assigned cases and confirm release requests from another manager."}
              </p>
              {!data.cases.length && <section>No cases to show.</section>}
              {data.cases.map((h) => (
                <RowAction
                  className="files-case-card"
                  key={h.id}
                  onClick={() => {
                    open(h);
                    view("details");
                  }}
                >
                  <span>
                    <strong>{h.reference}</strong>
                    <small>
                      {h.files} {h.files === 1 ? "file" : "files"} · {h.closed ? "Closed " + stamp(h.closed) : "Until " + stamp(h.until)}
                    </small>
                  </span>
                  <span>
                    {closed(h) ? "Closed" : h.request ? "Release requested" : "Active"}
                    <JigChevronRight aria-hidden size={16} />
                  </span>
                </RowAction>
              ))}
              <Pages skip={offset} limit={25} more={data.more} go={list} />
            </>
          )}
          {(screen === "new" || screen === "add") && <Choose base={active} />}
          {active && screen !== "add" && (
            <>
              <div className="files-case-bar">
                <h3>{active.reference}</h3>
                <strong>{past ? "Closed" : "Active hold"}</strong>
              </div>
              {screen === "details" && (
                <>
                  <section>
                    <dl>
                      <dt>Opened by</dt>
                      <dd>
                        {name(active.owner)} · {stamp(active.created)}
                      </dd>
                      <dt>{active.closed ? "Closed" : "Held until"}</dt>
                      <dd>{stamp(active.closed ?? active.until)}</dd>
                      <dt>Scope</dt>
                      <dd>
                        {active.files} {active.files === 1 ? "file" : "files"} · All versions
                      </dd>
                      {current && (
                        <>
                          <dt>Your access ends</dt>
                          <dd>{stamp(grant!.expires)}</dd>
                        </>
                      )}
                    </dl>
                    <div className="files-case-row">
                      {current && active.can.review && (
                        <Button variant="primary" onClick={() => view("search")}>
                          Search versions
                        </Button>
                      )}
                      {owner && !past && !active.request && <Button onClick={() => view("add")}>Add files</Button>}
                      {owner && !past && <Button onClick={() => view("rights")}>Reviewer access</Button>}
                      {active.can.audit && (owner || current) && <Button onClick={() => view("audit")}>Case activity</Button>}
                    </div>
                    {owner && !past && !current && (
                      <p>Opening a hold gives you the case log. Searching and exporting versions require a separate grant from another owner.</p>
                    )}
                  </section>
                  {!past && <Decisions hold={active} />}
                </>
              )}
              {screen === "rights" && !past && owner && <Permissions hold={active} />}
              {screen === "search" && current && active.can.review && <Evidence hold={active} />}
              {screen === "audit" && active.can.audit && (owner || current) && <CasesLog hold={active} />}
              {((screen === "search" && !current) || (screen === "audit" && !owner && !current) || (screen === "rights" && past)) && (
                <p role="status">This access period ended. Return to All cases to refresh.</p>
              )}
            </>
          )}
        </div>
      </Modal>
    </Context.Provider>
  );
}
