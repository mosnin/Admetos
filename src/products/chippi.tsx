import { useState } from "react";
import { CalendarClock, MapPin, Plus, X } from "lucide-react";
import LabelInput from "../../platform/apps/web/src/apollo/bencho/label-input";
import { LocalActions } from "./actions";

const format = new Intl.DateTimeFormat(undefined, {
  weekday: "short", month: "long", day: "numeric", year: "numeric",
  hour:"numeric", minute:"2-digit", timeZoneName:"short",
});

export default function Chippi() {
  const [building, name] = useState("");
  const [slots, schedule] = useState([""]);
  const zone = format.resolvedOptions().timeZone;
  const valid = slots.filter(Boolean);
  const times = valid.map(s => new Date(s));
  const incompatible = times.some((d,i) => !Number.isFinite(d.getTime()) || d.getTime() <= Date.now() ||
    d.getHours() !== Number(valid[i]!.slice(11,13)));
  const issue = incompatible ? "Choose a future time that exists in your time zone." :
    new Set(valid).size < valid.length ? "Choose two different times." : "";
  const draft = !issue && building.trim() && valid.length ? [
    "Thanks for your interest in " + building.trim() + ".",
    (valid.length === 1 ? "Would this time work for a tour?" : "Would either of these times work for a tour?"),
    ...times.map(time => "• " + format.format(time)),
    "Please confirm your preferred time. I’ll check availability before booking.",
  ].join("\n\n") : "";
  return <section className="tour-room">
    <div className="tour-head"><CalendarClock size={24}/><h2>Suggest a tour</h2></div>
    <div className="product-form">
      <LabelInput label="Property or listing" maxLength={160} autoComplete="off" value={building} onChange={name}/>
      <div className="tour-slots">
        <header><span>Proposed times</span><small><MapPin size={14}/>{zone.replaceAll("_"," ")}</small></header>
        {slots.map((slot,i) => <div key={i}>
          <input aria-label={"Tour time " + (i+1)} type="datetime-local" className="orbit-field" value={slot}
            onChange={e => schedule(slots.map((s,n) => n === i ? e.target.value : s))}/>
          {i===1 && <button className="orbit-button" aria-label="Remove second time" data-icon data-variant="ghost"
            onClick={() => schedule(slots.slice(0,1))}><X size={16}/></button>}
        </div>)}
        {slots.length < 2 && <button type="button" className="site-link" onClick={() => schedule([...slots,""])}>
          <Plus size={15}/>Offer another time</button>}
        {issue && <p role="alert">{issue}</p>}
      </div>
      {draft && <blockquote>{draft}</blockquote>}
      <p>Check availability in Chippi before you send the message. Times here are suggestions only.</p>
      <LocalActions value={draft} name="tour-options.txt" copy="Copy message" reset={() => {name("");schedule([""]);}}/>
    </div>
  </section>;
}
