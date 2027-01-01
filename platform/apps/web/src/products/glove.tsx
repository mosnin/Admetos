import { useState } from "react";
import { MonitorPlay, PencilLine } from "lucide-react";
import LabelInput from "../apollo/bencho/label-input";
import StepPlayer from "../apollo/bencho/step-player";
import { LocalActions } from "./actions";
import "./glove.css";

const cues = [
  ["Start", "Which customer question will you answer?"],
  ["Show", "What action can you show safely?"],
  ["Finish", "What should the viewer see or try next?"],
] as const;

export default function Glove() {
  const [audience, name] = useState("");
  const [lines, set] = useState(["", "", ""]);
  const [rehearse, play] = useState(false);
  const [at, move] = useState(0);
  const ready = !!audience.trim() && lines.every(line => line.trim());
  const output = ready ? [
    "Demo for " + audience.trim(),
    ...cues.map(([label],i) => label + "\n" + lines[i]!.trim()),
    "Use a demo account. Stop before changing real records or sharing customer information.",
  ].join("\n\n") : "";
  return <section className="product-form rehearsal">
    <header><h2>{rehearse ? "Rehearsal" : "Plan a live demo"}</h2>
      {rehearse && <button type="button" className="site-link" onClick={() => play(false)}><PencilLine size={15}/>Edit</button>}
    </header>
    {rehearse ? <div className="rehearsal-cues">
      <div className="rehearsal-stage" aria-live="polite" aria-atomic="true">
        <small>{audience}</small>
        <strong>{lines[at]}</strong>
        <span>{at + 1} / {lines.length} · {cues[at]![0]}</span>
      </div>
      <StepPlayer steps={cues.length} pace={10} onStep={move}/>
      <p>Press play for ten seconds per cue, or choose a dot to move at your own pace. Only you can see this rehearsal.</p>
    </div> : <>
      <LabelInput label="Audience" value={audience} onChange={name} autoComplete="off" maxLength={70}/>
      <ol>{cues.map(([label,question],i) => <li key={label}>
        <label><span>{i+1}</span>{label}<textarea className="orbit-field" value={lines[i]} placeholder={question} rows={2}
          maxLength={220} onChange={e => set(lines.map((line,n) => n===i ? e.target.value : line))}/></label>
      </li>)}</ol>
      <button type="button" className="orbit-button" disabled={!ready} onClick={() => {move(0);play(true);}}>
        <MonitorPlay size={17}/>Rehearse demo
      </button>
      <p>Use sample data. Nothing here starts a live session or shares your screen.</p>
    </>}
    <LocalActions value={output} name="demo-cues.txt" copy="Copy cues"
      reset={() => { name(""); set(["","",""]); play(false); move(0); }}/>
  </section>;
}
