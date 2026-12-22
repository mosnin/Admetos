import { floorArt } from "../../../../packages/site-kit/src/gradient-floor";
import { animateFloor } from "../lib/feedback/floor";
// Setup (/welcome): one question per screen, then the dashboard. Name the workspace, turn on products, make the
// first agent, connect an AI client, invite people, read back what was done. The frame, the step motion, the
// progress bar and focus handling are Podium's onboarding (apps/web/src/pages/Welcome.tsx and components/steps.tsx
// there, our own code); the questions, the data and the save are Admetos's (lib/onboarding/*).
// It saves once, at the end, through the client port (setup / saveSetup), which Accounts serves (ADR 0051).
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import claudeMark from "@admetos/site-kit/marks/claude.svg?url";
import codexMark from "@admetos/site-kit/marks/codex.svg?url";
import grokMark from "@admetos/site-kit/marks/grok.svg?url";
import type { AiClient, SetupLedgerEntry, SetupState } from "../client/types";
import { Orb, ORB_CHOICES } from "../components/agent";
import { BrandLogo } from "../components/brand-logo";
import { ArrowRight, Check, ChevronLeft, Copy } from "../components/icons";
import { leaveSetup } from "../lib/feedback/react";
import { Choice, StepHead, StepProgress, Steps } from "../components/steps";
import { Button, cx, Empty, ErrorText, Field, FieldGroup, Input } from "../components/ui";
import { intentKey, useClient, useResource } from "../lib/data";
import { LEDGER_LINE } from "../lib/onboarding/ledger";
import { installFor, PRODUCTS } from "../lib/onboarding/products";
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
const SAVE_FAILED = "Setup could not be saved. Try again in a moment.";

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
  if (setup.status !== "ready")
    return (
      <Frame>
        {setup.status === "error" ? <Empty title="Setup is not available">Try again in a moment.</Empty> : <div aria-label="Loading" role="status" />}
      </Frame>
    );
  return <Flow state={setup.data} personal={viewer.status === "ready" ? viewer.data.workspace.personal : true} onSaved={setup.set} />;
}

/** Podium's onboarding frame: the canvas, one card, the mark and name, and Back on the right. */
function Frame({ back, children }: { back?: () => void; children: React.ReactNode }) {
  const floor = useRef<HTMLDivElement>(null);
  useEffect(() => floor.current ? animateFloor(floor.current) : undefined, []);
  return (
    <main className="min-h-dvh bg-canvas p-2">
      <div className="ad-setup flex min-h-[calc(100dvh-1rem)] flex-col rounded-[20px] bg-background px-6 py-8 shadow-panel sm:px-10">
        <div className="ui-gf" aria-hidden="true" ref={floor} dangerouslySetInnerHTML={{__html:floorArt()}} />
        <header className="mx-auto flex h-8 w-full max-w-160 items-center justify-between">
          <div className="flex items-center gap-2">
            <BrandLogo brand="admetos" size={28} />
            <span className="text-[17px] font-semibold tracking-tight">Admetos</span>
          </div>
          {back ? (
            <button type="button" onClick={back} className="press -mr-2 flex items-center gap-1 rounded-lg px-2 py-1 text-[14px] text-muted-foreground hover:text-foreground">
              <ChevronLeft className="size-4" /> Back
            </button>
          ) : null}
        </header>
        {children}
      </div>
    </main>
  );
}

function Flow({ state, personal, onSaved }: { state: SetupState; personal: boolean; onSaved: (s: SetupState) => void }) {
  const client = useClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const asked = params.get("step") as Step | null;
  // A personal workspace has no invitations (Accounts refuses them), so its setup ends at the client.
  const order = personal ? ORDER.filter((s) => s !== "people") : ORDER;
  const step: Step = asked && order.includes(asked) ? asked : "workspace";
  const [dir, setDir] = useState<1 | -1>(1);
  const go = (s: Step, d: 1 | -1 = 1) => {
    setFailed(false);
    setDir(d);
    setParams(s === "workspace" ? {} : { step: s });
  };
  const [draft, setDraft] = useState<Draft>(() => ({ workspaceName: state.workspaceName, products: [...state.products], agentName: "", orb: 0, client: state.client, invites: ["", "", ""] }));
  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const [busy, setBusy] = useState(false);
  const [ledger, setLedger] = useState<SetupLedgerEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const key = useRef(intentKey());

  const index = order.indexOf(step);
  const back = index > 0 && step !== "done" && !busy ? () => go(order[index - 1]!, -1) : undefined;
  const next = () => go(order[index + 1]!);
  const name = draft.workspaceName.trim();
  const agentName = draft.agentName.trim();
  const invites = draft.invites.map((e) => e.trim()).filter(Boolean);
  const badInvite = invites.some((e) => !EMAIL.test(e));

  const save = async (over: { invites: string[]; client?: AiClient | null }) => {
    setBusy(true);
    setFailed(false);
    try {
      const out = await client.saveSetup(
        {
          workspaceName: name,
          products: draft.products,
          agent: state.agent || !agentName ? null : { name: agentName, orb: draft.orb },
          client: over.client === undefined ? draft.client : over.client,
          invites: over.invites,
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
  const finish = (event: React.MouseEvent<HTMLButtonElement>) => {
    leaveSetup(event.currentTarget);
    navigate("/");
  };
  const toggleProduct = (id: string) => patch({ products: draft.products.includes(id) ? draft.products.filter((p) => p !== id) : [...draft.products, id] });
  const submit = (fn: () => void) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    fn();
  };
  const wide = step === "products" || step === "agent";
  const at = step === "done" ? -1 : index;

  return (
    <Frame back={back}>
      {/* Anchored from the top, not centred: the progress bar and the question stay put while steps change height. */}
      <div className={cx("mx-auto w-full pb-10 pt-[7vh] sm:pt-[10vh]", wide ? "max-w-140" : "max-w-105")}>
        {at >= 0 && <StepProgress at={at} of={order.length - 1} className="mx-auto mb-10 w-full max-w-105" />}
        <Steps step={step} direction={dir}>
          {step === "workspace" && (
            <form onSubmit={submit(() => name && name.length <= NAME_MAX && next())}>
              <StepHead title="Name your workspace">{personal ? "It is yours. You can bring people in later." : "Everyone in it sees this name."}</StepHead>
              <Field label="Workspace name">
                <Input value={draft.workspaceName} onChange={(e) => patch({ workspaceName: e.target.value })} maxLength={NAME_MAX} required autoComplete="organization" placeholder="Acme" />
              </Field>
              <Button type="submit" variant="primary" size="lg" className="mt-6 w-full" disabled={!name}>
                Continue
              </Button>
            </form>
          )}

          {step === "products" && (
            <div>
              <StepHead title="Turn on products">Each one works with the same people, agents and approvals. Add more any time.</StepHead>
              <div className="grid gap-2 sm:grid-cols-2">
                {PRODUCTS.map((p) => (
                  <Choice key={p.id} selected={draft.products.includes(p.id)} icon={<BrandLogo brand={p.id} size={36} />} title={p.name} onClick={() => toggleProduct(p.id)}>
                    {p.tagline || undefined}
                  </Choice>
                ))}
              </div>
              <div className="mx-auto max-w-105">
                <Button variant="primary" size="lg" className="mt-6 w-full" onClick={next} data-autofocus disabled={!draft.products.length}>
                  Continue
                </Button>
                {draft.products.length ? null : (
                  <Button variant="ghost" size="lg" className="mt-2 w-full" onClick={next}>
                    Not now
                  </Button>
                )}
              </div>
            </div>
          )}

          {step === "agent" &&
            (state.agent ? (
              <div className="mx-auto max-w-105">
                <StepHead title={`Meet ${state.agent.name}`}>Your first agent. It works under your workspace's rules and asks before anything risky.</StepHead>
                <AgentCard agent={state.agent} />
                <Button variant="primary" size="lg" className="mt-6 w-full" onClick={next} data-autofocus>
                  Continue
                </Button>
              </div>
            ) : (
              <form className="mx-auto max-w-105" onSubmit={submit(() => agentName && next())}>
                <StepHead title="Make your first agent">It works under your workspace's rules and asks before anything risky.</StepHead>
                <Field label="Name">
                  <Input value={draft.agentName} onChange={(e) => patch({ agentName: e.target.value })} maxLength={40} placeholder="Scout" autoComplete="off" />
                </Field>
                <div className="mt-5">
                  <FieldGroup label="Colour">
                    <div role="radiogroup" aria-label="Colour" className="grid grid-cols-6 gap-1.5">
                      {ORB_CHOICES.map((c) => (
                        <button
                          key={c.index}
                          type="button"
                          role="radio"
                          aria-checked={draft.orb === c.index}
                          aria-label={`Colour ${c.index + 1}`}
                          onClick={() => patch({ orb: c.index })}
                          className={cx(
                            "press grid aspect-square place-items-center rounded-[14px] border transition-colors duration-[var(--duration-quick)]",
                            draft.orb === c.index ? "border-foreground bg-subtle" : "border-border bg-card hover:bg-subtle",
                          )}
                        >
                          <Orb agent={{ id: `agt_colour${c.index}`, orb: c.index }} size={32} />
                        </button>
                      ))}
                    </div>
                  </FieldGroup>
                </div>
                <Button type="submit" variant="primary" size="lg" className="mt-6 w-full" disabled={!agentName}>
                  {agentName ? `Make ${agentName}` : "Continue"}
                </Button>
                <Button variant="ghost" size="lg" className="mt-2 w-full" onClick={() => (patch({ agentName: "" }), next())}>
                  Not now
                </Button>
              </form>
            ))}

          {step === "client" && (
            <div>
              <StepHead title="Connect an AI client">Your workspace has one address. Run this where the client lives.</StepHead>
              <div role="radiogroup" aria-label="AI client" className="space-y-2.5">
                {CLIENTS.map((c) => (
                  <Choice key={c.id} selected={draft.client === c.id} icon={<VendorMark src={c.mark} tile={c.tile} />} title={c.name} onClick={() => patch({ client: c.id })} />
                ))}
              </div>
              {draft.client ? <CopyBox value={installFor(draft.client, state.mcpUrl).command} /> : null}
              {personal && failed ? <ErrorText error={SAVE_FAILED} /> : null}
              <Button variant="primary" size="lg" className="mt-6 w-full" disabled={!draft.client} loading={personal && busy} onClick={() => (personal ? void save({ invites: [] }) : next())}>
                {personal ? "Finish" : "Continue"}
              </Button>
              <Button variant="ghost" size="lg" className="mt-2 w-full" disabled={busy} onClick={() => (patch({ client: null }), personal ? void save({ invites: [], client: null }) : next())}>
                Not now
              </Button>
            </div>
          )}

          {step === "people" && (
            <form onSubmit={submit(() => !badInvite && void save({ invites }))}>
              <StepHead title="Invite people">They join this workspace and see what its agents do.</StepHead>
              <FieldGroup label="Email addresses">
                <div className="space-y-2">
                  {draft.invites.map((v, i) => (
                    <Input
                      key={i}
                      type="email"
                      inputMode="email"
                      autoComplete="off"
                      value={v}
                      placeholder="name@company.com"
                      aria-label={`Email ${i + 1}`}
                      aria-invalid={(v.trim() !== "" && !EMAIL.test(v.trim())) || undefined}
                      onChange={(e) => patch({ invites: draft.invites.map((x, j) => (j === i ? e.target.value : x)) })}
                    />
                  ))}
                </div>
              </FieldGroup>
              <ErrorText error={failed ? SAVE_FAILED : badInvite ? "Check the email addresses." : null} />
              <Button type="submit" variant="primary" size="lg" className="mt-6 w-full" disabled={badInvite || !invites.length} loading={busy}>
                Send invites
              </Button>
              <Button variant="ghost" size="lg" className="mt-2 w-full" disabled={busy} onClick={() => void save({ invites: [] })}>
                I'll do it later
              </Button>
            </form>
          )}

          {step === "done" && (
            <div>
              <StepHead title="Your workspace is ready">Everything here can be changed later.</StepHead>
              {ledger?.length ? (
                <ul className="divide-y divide-border overflow-hidden rounded-[20px] border border-border bg-card">
                  {ledger.map((l) => (
                    <li key={l.code} className="flex items-center gap-3 px-5 py-3 text-[14px]">
                      <Check className="size-4 shrink-0 text-floor" />
                      <span className="min-w-0 flex-1">{LEDGER_LINE[l.code](l.value)}</span>
                      <Link to={l.href} className="press shrink-0 rounded-lg px-2 py-1 text-[13px] text-muted-foreground hover:text-foreground">
                        Change
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
              <Button variant="primary" size="lg" className="mt-6 w-full" onClick={finish} data-autofocus>
                Open the dashboard <ArrowRight />
              </Button>
            </div>
          )}
        </Steps>
      </div>
    </Frame>
  );
}

/** The agent the workspace already has, as Podium's onboarding introduces one: its face, its name, one line. */
function AgentCard({ agent }: { agent: NonNullable<SetupState["agent"]> }) {
  return (
    <div className="flex items-center gap-4 rounded-[20px] border border-border bg-card p-5">
      <Orb agent={agent} size={64} />
      <div className="min-w-0">
        <div className="truncate text-[17px] font-medium">{agent.name}</div>
        <div className="text-[14px] text-muted-foreground">Agent</div>
      </div>
    </div>
  );
}

/** A line to copy, as Podium's CopyBox draws it: the text, and a copy control that turns into a check. */
function CopyBox({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="mt-4 flex items-start gap-2 rounded-[14px] border border-border bg-background p-2">
      <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs">{value}</pre>
      <button
        type="button"
        aria-label={done ? "Copied" : "Copy"}
        className="press grid size-6 shrink-0 place-items-center rounded-lg text-muted-foreground hover:text-foreground"
        onClick={() => {
          void navigator.clipboard?.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      >
        {done ? <Check className="size-4 text-floor" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

/** A vendor's mark on a 36px tile: a one-colour mark in the text colour, or the vendor's own tile as it is. */
function VendorMark({ src, tile }: { src: string; tile?: boolean }) {
  if (tile) return <img src={src} alt="" width={36} height={36} className="shrink-0 rounded-lg" />;
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">
      <span aria-hidden className="block size-[18px] bg-foreground [mask:var(--mark)_center/contain_no-repeat]" style={{ "--mark": `url("${src}")` } as React.CSSProperties} />
    </span>
  );
}
