// Setup (/welcome): one question per screen, then the dashboard. Name the workspace, turn on products, make the
// first agent, connect an AI client, invite people, read back what was done. The flow's structure, keyboard and
// motion are ported from Chippi's onboarding (apps/web/components/onboarding/onboarding-flow.tsx and
// app/welcome/page.tsx there, the owner's own code) to react-router; the words and the steps are Admetos's.
// It saves once, at the end, through the client port (setup / saveSetup), which Accounts serves (ADR 0051).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import claudeMark from "@admetos/site-kit/marks/claude.svg?url";
import codexMark from "@admetos/site-kit/marks/codex.svg?url";
import grokMark from "@admetos/site-kit/marks/grok.svg?url";
import type { AiClient, SetupLedgerEntry, SetupState } from "../client/types";
import { Orb, ORB_CHOICES } from "../components/agent";
import { BrandLogo } from "../components/brand-logo";
import { Copy } from "../components/icons";
import { ChipSelect, OptionList, SetupFrame, Task, useSetupKeys } from "../components/onboarding/setup-frame";
import { TypingText } from "../components/onboarding/typing-text";
import { setPreloaderFlag } from "../components/preloader/flag";
import { IconButton } from "../components/ui";
import { intentKey, useClient, useResource } from "../lib/data";
import { LEDGER_LINE } from "../lib/onboarding/ledger";
import { installFor, PRODUCTS, productName } from "../lib/onboarding/products";
import { SETUP_STEPS, type SetupStepId } from "../lib/onboarding/steps";

type Step = SetupStepId | "done";
const ORDER: Step[] = [...SETUP_STEPS.map((s) => s.id), "done"];
// Claude's and Grok's marks are one colour and take the text colour; Codex's is its own tile, drawn as it is.
const CLIENTS: { id: AiClient; name: string; mark: string; tile?: boolean }[] = [
  { id: "claude", name: "Claude", mark: claudeMark },
  { id: "codex", name: "Codex", mark: codexMark, tile: true },
  { id: "grok", name: "Grok", mark: grokMark },
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_MAX = 60;

interface Draft {
  workspaceName: string;
  products: string[];
  agentName: string;
  orb: number;
  client: AiClient | null;
  invites: string[];
}

export function WelcomePage() {
  const setup = useResource("setup", (c) => c.setup());
  const viewer = useResource("viewer", (c) => c.viewer());
  useEffect(() => {
    document.title = "Set up · Admetos";
  }, []);
  if (setup.status !== "ready") {
    return (
      <SetupFrame preview={<Preview draft={null} state={null} personal />}>
        <span className="ob-mark">
          <BrandLogo brand="admetos" size={28} />
        </span>
        <div className="flex flex-col gap-3" aria-label={setup.status === "error" ? "Setup is not available" : "Loading"}>
          <span className="ob-skel w-2/3" />
          <span className="ob-skel w-1/2" />
        </div>
      </SetupFrame>
    );
  }
  return <Flow state={setup.data} personal={viewer.status === "ready" ? viewer.data.workspace.personal : true} onSaved={setup.set} />;
}

function Flow({ state, personal, onSaved }: { state: SetupState; personal: boolean; onSaved: (s: SetupState) => void }) {
  const client = useClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const asked = params.get("step") as Step | null;
  // A personal workspace has no invitations (Accounts refuses them), so its setup ends at the client.
  const order = personal ? ORDER.filter((s) => s !== "people") : ORDER;
  const step: Step = asked && order.includes(asked) ? asked : "workspace";
  const go = useCallback((s: Step) => setParams(s === "workspace" ? {} : { step: s }), [setParams]);
  const [draft, setDraft] = useState<Draft>(() => ({ workspaceName: state.workspaceName, products: [...state.products], agentName: "", orb: 0, client: state.client, invites: ["", "", ""] }));
  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const [busy, setBusy] = useState(false);
  const [ledger, setLedger] = useState<SetupLedgerEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const key = useRef(intentKey());

  const index = order.indexOf(step);
  const back = index > 0 && step !== "done" ? () => go(order[index - 1]!) : undefined;
  const next = () => go(order[index + 1]!);
  const name = draft.workspaceName.trim();
  const agentName = draft.agentName.trim();
  const invites = draft.invites.map((e) => e.trim()).filter(Boolean);
  const badInvite = invites.some((e) => !EMAIL.test(e));

  const save = async (skipInvites: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      const out = await client.saveSetup(
        {
          workspaceName: name,
          products: draft.products,
          agent: state.agent || !agentName ? null : { name: agentName, orb: draft.orb },
          client: draft.client,
          invites: skipInvites ? [] : invites,
        },
        key.current,
      );
      onSaved(out.state);
      setLedger(out.ledger);
      go("done");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const finish = () => {
    setPreloaderFlag();
    navigate("/");
  };

  const toggleProduct = (id: string) => patch({ products: draft.products.includes(id) ? draft.products.filter((p) => p !== id) : [...draft.products, id] });
  const onNumber = useMemo(() => {
    if (step === "products") return (i: number) => PRODUCTS[i] && toggleProduct(PRODUCTS[i].id);
    if (step === "agent" && !state.agent) return (i: number) => ORB_CHOICES[i] && patch({ orb: i });
    if (step === "client") return (i: number) => CLIENTS[i] && patch({ client: CLIENTS[i].id });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, draft.products, state.agent]);

  let task: React.ReactNode;
  let primary: { label: string; onClick: () => void; disabled?: boolean; busy?: boolean };
  switch (step) {
    case "workspace":
      primary = { label: "Continue", onClick: next, disabled: !name || name.length > NAME_MAX };
      task = (
        <Task stepKey={step} greeting={<TypingText text="Hello" />} title="Name your workspace" subtitle={personal ? "It is yours. You can bring people in later." : "Everyone in it sees this name."} primary={primary} strip={<p className="ob-strip">{name || "Your workspace"}</p>}>
          <label className="flex flex-col gap-2">
            <span className="ob-label">Workspace name</span>
            <input className="ob-field" value={draft.workspaceName} onChange={(e) => patch({ workspaceName: e.target.value })} maxLength={NAME_MAX} autoFocus autoComplete="organization" aria-invalid={!name || undefined} />
          </label>
        </Task>
      );
      break;
    case "products":
      primary = { label: draft.products.length ? "Continue" : "Skip for now", onClick: next };
      task = (
        <Task stepKey={step} title="Turn on products" subtitle="Each one works with the same people, agents and approvals. Add more any time." primary={primary} secondary={back && { label: "Back", onClick: back }} strip={<p className="ob-strip">{draft.products.length ? draft.products.map(productName).join(", ") : "None yet"}</p>}>
          <ChipSelect label="Products" options={PRODUCTS.map((p) => ({ id: p.id, label: p.name, lead: <BrandLogo brand={p.id} size={22} /> }))} selected={draft.products} onToggle={toggleProduct} />
        </Task>
      );
      break;
    case "agent":
      primary = { label: state.agent || agentName ? "Continue" : "Skip for now", onClick: next };
      task = state.agent ? (
        <Task stepKey={step} title="Your first agent" subtitle="It works under your workspace's rules and asks before anything risky." primary={primary} secondary={back && { label: "Back", onClick: back }}>
          <div className="flex items-center gap-3">
            <Orb agent={state.agent} size={40} />
            <span className="text-[15px] font-medium">{state.agent.name}</span>
          </div>
        </Task>
      ) : (
        <Task stepKey={step} title="Make your first agent" subtitle="It works under your workspace's rules and asks before anything risky." primary={primary} secondary={back && { label: "Back", onClick: back }} strip={<p className="ob-strip">{agentName || "No agent yet"}</p>}>
          <label className="flex flex-col gap-2">
            <span className="ob-label">Name</span>
            <input className="ob-field" value={draft.agentName} onChange={(e) => patch({ agentName: e.target.value })} maxLength={40} placeholder="Scout" autoFocus />
          </label>
          <div className="flex flex-col gap-2">
            <span className="ob-label" id="ob-colour">
              Colour
            </span>
            <div role="radiogroup" aria-labelledby="ob-colour" className="ob-swatches">
              {ORB_CHOICES.map((c) => (
                <button key={c.index} type="button" role="radio" aria-checked={draft.orb === c.index} aria-label={`Colour ${c.index + 1}`} onClick={() => patch({ orb: c.index })} className="ob-swatch press">
                  <Orb agent={{ id: `agt_colour${c.index}`, orb: c.index }} size={24} />
                </button>
              ))}
            </div>
          </div>
        </Task>
      );
      break;
    case "client": {
      const line = draft.client ? installFor(draft.client, state.mcpUrl) : null;
      primary = personal ? { label: "Finish", onClick: () => void save(true), busy } : { label: draft.client ? "Continue" : "Skip for now", onClick: next };
      task = (
        <Task stepKey={step} title="Connect an AI client" subtitle="Your workspace has one address. Run this where the client lives." primary={primary} secondary={back && { label: "Back", onClick: back, disabled: busy }} note={personal && failed ? "Setup could not be saved. Try again in a moment." : undefined}>
          <OptionList label="AI client" value={draft.client} onChange={(id) => patch({ client: id })} options={CLIENTS.map((c) => ({ id: c.id, label: c.name, lead: <VendorMark src={c.mark} tile={c.tile} /> }))} />
          {line ? (
            <div className="ob-code">
              <code>{line.command}</code>
              <IconButton icon={Copy} label="Copy" onClick={() => void navigator.clipboard?.writeText(line.command)} />
            </div>
          ) : null}
        </Task>
      );
      break;
    }
    case "people":
      primary = { label: invites.length ? "Send invites" : "Finish", onClick: () => void save(false), disabled: badInvite, busy };
      task = (
        <Task
          stepKey={step}
          title="Invite people"
          subtitle="They join this workspace and see what its agents do."
          primary={primary}
          secondary={invites.length ? { label: "Skip", onClick: () => void save(true), disabled: busy } : back && { label: "Back", onClick: back, disabled: busy }}
          note={failed ? "Setup could not be saved. Try again in a moment." : badInvite ? "Check the email addresses." : undefined}
        >
          {draft.invites.map((v, i) => (
            <input key={i} className="ob-field" type="email" inputMode="email" autoComplete="off" value={v} placeholder="name@company.com" aria-label={`Email ${i + 1}`} aria-invalid={(v.trim() !== "" && !EMAIL.test(v.trim())) || undefined} onChange={(e) => patch({ invites: draft.invites.map((x, j) => (j === i ? e.target.value : x)) })} autoFocus={i === 0} />
          ))}
        </Task>
      );
      break;
    case "done":
      primary = { label: "Open the dashboard", onClick: finish };
      task = (
        <Task stepKey={step} title="Your workspace is ready" primary={primary}>
          {ledger ? (
            <ul className="flex flex-col gap-2.5">
              {ledger.map((l) => (
                <li key={l.code} className="flex items-baseline gap-3 text-[14px]">
                  <span className="min-w-0 flex-1">{LEDGER_LINE[l.code](l.value)}</span>
                  <Link to={l.href} className="shrink-0 text-[13px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                    Change
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ob-subtitle">Everything here can be changed later.</p>
          )}
        </Task>
      );
      break;
  }

  useSetupKeys({ onNumber, onEnter: primary.disabled || primary.busy ? undefined : primary.onClick, onEscape: back });

  return <SetupFrame preview={<Preview draft={draft} state={state} personal={personal} />}>{task}</SetupFrame>;
}

/** A vendor's mark: a one-colour mark in the text colour, or the vendor's own tile. */
function VendorMark({ src, tile }: { src: string; tile?: boolean }) {
  if (tile) return <img src={src} alt="" width={18} height={18} className="shrink-0 rounded-[5px] shadow-hairline" />;
  return <span aria-hidden className="ob-vendor" style={{ "--mark": `url("${src}")` } as React.CSSProperties} />;
}

/** The workspace as it is taking shape. Decoration for sighted people: the task column says everything. */
function Preview({ draft, state, personal }: { draft: Draft | null; state: SetupState | null; personal: boolean }) {
  const name = draft?.workspaceName.trim() || "Your workspace";
  const agent = state?.agent ?? (draft?.agentName.trim() ? { id: "agt_preview", name: draft.agentName.trim(), orb: draft.orb } : null);
  const client = CLIENTS.find((c) => c.id === draft?.client);
  const invites = draft?.invites.filter((e) => EMAIL.test(e.trim())).length ?? 0;
  return (
    <>
      <div className="ob-pv-band">
        <div className="ob-pv-who">
          <BrandLogo brand="admetos" size={40} />
          <div className="min-w-0">
            <p className="ob-pv-name truncate">{name}</p>
            <p className="ob-meta">{personal ? "Personal workspace" : "Team workspace"}</p>
          </div>
        </div>
      </div>
      <div className="ob-pv-body">
        <section className="ob-pv-section">
          <p className="ob-label">Products</p>
          {draft?.products.length ? (
            <div className="flex flex-wrap gap-2">
              {draft.products.map((id) => (
                <span key={id} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card py-1 pr-2.5 pl-1 text-[12px] font-medium">
                  <BrandLogo brand={id} size={18} />
                  {productName(id)}
                </span>
              ))}
            </div>
          ) : (
            <span className="ob-skel w-1/2" />
          )}
        </section>
        <section className="ob-pv-section">
          <p className="ob-label">Agents</p>
          {agent ? (
            <div className="ob-pv-row">
              <Orb agent={agent} size={24} />
              <span className="truncate">{agent.name}</span>
              <span className="ob-pv-state">Idle</span>
            </div>
          ) : (
            <span className="ob-skel w-2/5" />
          )}
        </section>
        <section className="ob-pv-section">
          <p className="ob-label">AI clients</p>
          {client ? (
            <div className="ob-pv-row">
              <VendorMark src={client.mark} tile={client.tile} />
              <span>{client.name}</span>
              <span className="ob-pv-state" data-tone="good">
                Ready
              </span>
            </div>
          ) : (
            <span className="ob-skel w-1/3" />
          )}
        </section>
        <section className="ob-pv-section">
          <p className="ob-label">People</p>
          <p className="text-[14px] text-muted-foreground">{invites ? `You and ${invites} invited` : "You"}</p>
        </section>
      </div>
    </>
  );
}
