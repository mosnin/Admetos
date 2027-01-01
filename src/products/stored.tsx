import { useState } from "react";
import { ArrowDown, Clock, Database } from "lucide-react";
import Switch from "../../platform/apps/web/src/apollo/bencho/liq-toggle";
import LabelInput from "../../platform/apps/web/src/apollo/bencho/label-input";
import { LocalActions } from "./actions";

export default function Stored() {
  const [old, previous] = useState("");
  const [current, correct] = useState("");
  const [source, cite] = useState("");
  const [time, timed] = useState(false);
  const [date, schedule] = useState("");
  const output = current.trim() && source.trim() && (!time || date) ? [
    "Proposed memory correction", old.trim() ? "Previous text\n" + old.trim() : "",
    "Use instead\n" + current.trim(), "Source\n" + source.trim(), time ? "Review on " + date : "",
  ].filter(Boolean).join("\n\n") : "";
  return <section className="memory-room product-form">
    <header><h2>Correct a memory</h2><Database size={21}/></header>
    <div className="memory-edit">
      <label>Previous wording <small>Optional</small><textarea rows={2} value={old} maxLength={700}
        placeholder="What has changed?" onChange={e => previous(e.target.value)}/></label>
      <ArrowDown size={30}/>
      <label>Proposed correction<textarea value={current} rows={3} maxLength={900} onChange={e => correct(e.target.value)}
        placeholder="Write one fact you can verify."/></label>
    </div>
    <LabelInput autoComplete="off" value={source} maxLength={220} label="Source or document name" onChange={cite}/>
    <div className="memory-review"><Clock size={17}/>Set a review date
      <Switch label="Set a review date" checked={time} onChange={timed}/></div>
    {time && <input type="date" aria-label="Review date" className="orbit-field" value={date} onChange={e => schedule(e.target.value)}/>}
    <p>Add a correction and its source, then check the original in Stored. This draft stays here until you copy or save it.</p>
    <LocalActions value={output} name="memory-correction.txt" copy="Copy correction"
      reset={() => {previous("");correct("");cite("");timed(false);schedule("");}}/>
  </section>;
}
