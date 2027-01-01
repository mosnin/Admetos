import { useState } from "react";
import { ArrowRight, FileText, Search } from "lucide-react";
import { SegmentedControl } from "../../platform/apps/web/src/apollo/components/SegmentedControl";
import { Copy } from "../../platform/apps/web/src/apollo/components/Copy";

const raw = import.meta.glob<string>("../../platform/integrations/mcp/{skills,products}/*/SKILL.md", {
  query: "?raw", import: "default", eager: true,
});
const guides = Object.entries(raw).map(([path, text]) => {
  const name = path.split("/").at(-2)!;
  return {
    name, text, title: text.match(/^# (.+)$/m)?.[1] ?? name,
    description: text.match(/^description: (.+)$/m)?.[1],
    app: path.includes("/products/") ? name.slice("admetos-app-".length) : "",
  };
}).sort((a,b) => a.name.localeCompare(b.name));

export default function Clusters() {
  const [query, find] = useState("");
  const [group, filter] = useState<"core"|"apps">("core");
  const [name, choose] = useState("admetos-setup");
  const found = guides.filter(g => !!g.app === (group === "apps") &&
    [g.name,g.title,g.description].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const current = found.find(g => g.name === name) ?? found[0];
  return <section className="skills-room product-form">
    <header><h2>Admetos skills</h2><span>{guides.length} guides</span></header>
    <div className="skills-filters">
      <SegmentedControl label="Skill type" options={[{value:"core",label:"Core"},{value:"apps",label:"Apps"}]} value={group}
        onChange={value => { filter(value); find(""); }}/>
      <label><Search size={15}/><input className="orbit-field" type="search" value={query} autoComplete="off"
        aria-label="Search skills" placeholder="Search skills" onChange={e => find(e.target.value)}/></label>
    </div>
    {current ? <>
      <div className="skill-links" role="group" aria-label="Guides">{found.map(g =>
        <button type="button" aria-pressed={current===g} key={g.name}
          onClick={() => choose(g.name)}>{g.app || g.name.slice("admetos-".length)}</button>)}</div>
      <article key={current.name}>
        <small><FileText size={15}/>{current.name}</small>
        <h3>{current.title}</h3>
        <p>{current.description}</p>
        <details><summary>Read SKILL.md</summary>
          <pre tabIndex={0}>{current.text}</pre>
          <Copy text={current.text} label="Copy skill"/>
        </details>
      </article>
      <div className="product-hand">
        <a className="orbit-button" href={"/connect/" + (current.app ? "?guide=" + current.app : "")}>
          {current.app ? "Include in setup" : "Get core skills"}<ArrowRight size={15}/>
        </a>
        <small>{current.app ? "Adds a guide to your standard package." : "Seven skills in a standard package."}</small>
      </div>
    </> : <p role="status">No matching guide. Try a shorter search or change the skill type.</p>}
  </section>;
}
