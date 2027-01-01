import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, PencilLine } from "lucide-react";
import { LocalActions } from "./actions";

const questions = [
  ["What was the last thing you tried to do?", "Start with one specific situation."],
  ["Where did you get stuck?", "What did you expect to happen? What happened instead?"],
  ["How did you get past it?", "If you’re still blocked, describe what you need."],
  ["What would a good result look like?", "Describe one change you could recognize."],
];

export default function TellMe() {
  const [at, move] = useState(0);
  const [answers, type] = useState<string[]>([]);
  const next = useRef<HTMLTextAreaElement>(null);
  const step = questions[at];
  function go(n: number) {
    move(n);
    requestAnimationFrame(() => next.current?.focus());
  }
  const output = questions.map(([question],i) => question + "\n" + answers[i]?.trim()).join("\n\n");
  return <section className="interview-room product-form">
    <header><h2>{step ? "A short interview" : "Your interview"}</h2>
      <span>{step ? (at+1) + " of " + questions.length : "Review"}</span>
    </header>
    <div className="interview-progress" aria-hidden>{questions.map((_,i) =>
      <span key={i} data-past={!!answers[i]?.trim()} data-current={at===i}/>)}</div>
    {step ? <>
      <label htmlFor="tell-answer" className="interview-question">{step[0]}</label>
      <textarea id="tell-answer" className="orbit-field" rows={5} maxLength={1500}
        placeholder={step[1]} ref={next} value={answers[at] || ""}
        onChange={e => type(questions.map((_,i) => i === at ? e.target.value : answers[i] || ""))}/>
      <div className="product-hand">
        {at > 0 && <button className="orbit-button" data-variant="outline" onClick={() => go(at-1)}><ArrowLeft size={15}/>Back</button>}
        <button className="orbit-button" disabled={!answers[at]?.trim()} onClick={() => go(at+1)}>
          {at+1 === questions.length ? "Review answers" : "Next question"}<ArrowRight size={15}/>
        </button>
      </div>
      <small>Your answers stay here until you copy or save them. Keep private customer details out of the interview.</small>
    </> : <>
      <ol className="interview-answers">{questions.map(([question],i) => <li key={i}>
        <button type="button" onClick={() => go(i)}><span>{question}</span><PencilLine size={14}/></button>
        <p>{answers[i]}</p>
      </li>)}</ol>
      <p>Select any question to edit. Copy or save the result before leaving this page.</p>
      <LocalActions value={output} name="tellme-interview.txt" copy="Copy answers" reset={() => { type([]); go(0); }}/>
    </>}
  </section>;
}
