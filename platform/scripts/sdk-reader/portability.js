// All identities are public synthetic inputs from the independently reconstructed population.
function setupTransfer({ $, el, set, count, assets, homeOf, HOME_BITS }) {
  const source = JSON.parse(assets["evidence/ranges-billion-independent.json"]).outcomes.mostPopulated;
  const trial = JSON.parse(assets["evidence/archive-move-node22.json"]).outcomes.archive;
  const origin = trial.archive.inventory.orgId;
  const subjects = source.ids.map(id=>"urn:admetos:demo:profile:"+id).sort();
  const positions = subjects.map(s=>homeOf("org_example2",s));
  const bind = (home,depth)=>home >>> (HOME_BITS-depth);
  const partition = depth=>positions.map(n=>bind(n,depth));
  const groups = partition(12);
  if (!subjects.every(s=>homeOf(origin,s)===source.home) || subjects.length!==trial.reads ||
      new Set(positions).size!==trial.homeCount || new Set(groups).size!==trial.prefixCount) {
    throw Error("The installed geometry differs from the archived file trial");
  }
  function distribution(depth) {
    const ids=partition(depth), counts=new Map();
    for (const key of ids) counts.set(key,(counts.get(key)||0)+1);
    return { ids, counts, largest: Math.max(...counts.values()) };
  }
  const independent = JSON.parse(assets["evidence/summary.json"]).ranges.archive.groups;
  for (const {depth,occupied,peak} of independent) {
    const {counts,largest}=distribution(depth);
    if (counts.size!==occupied || largest!==peak) {
      throw Error("Recomputed groups differ from the independent file census");
    }
  }
  const selector = $("transfer-profile"), bits = $("transfer-prefix");
  subjects.forEach((s,i)=>{
    const choice=el("option",s.split(":").at(-1));
    choice.value=i;
    selector.append(choice);
  });
  selector.selectedIndex=groups.findIndex((g,i)=>groups.lastIndexOf(g)!==i);
  function mark(tag,params,kind) {
    const node=document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key,value] of Object.entries(params)) node.setAttribute(key,value);
    node.setAttribute("class",kind);
    $("transfer-paths").append(node);
  }
  const span=2**HOME_BITS;
  const x=h=>10+620*h/span;
  function paint() {
    const pick=Number(selector.value), depth=Number(bits.value);
    const {ids,counts,largest}=distribution(depth);
    const group=ids[pick], inGroup=counts.get(group), size=span/(2**depth);
    set("transfer-total",subjects.length);
    set("transfer-homes","1 → "+count(new Set(positions).size));
    set("transfer-groups","1 → "+count(counts.size));
    set("transfer-peak",count(subjects.length)+" → "+count(largest));
    set("transfer-from","Home "+count(source.home));
    set("transfer-to","Home "+count(positions[pick]));
    const graph=$("transfer-paths");
    graph.replaceChildren();
    const width=Math.max(3,620*size/span);
    mark("rect",{x:x((group+.5)*size)-width/2,y:116,width,height:31},"interval");
    for (const y of [8,140]) mark("line",{x1:10,x2:630,y1:y,y2:y},"axis");
    function trace(i) {
      const a=x(source.home), b=x(positions[i]);
      const kind=i===pick ? "focus" : (ids[i]===group ? "same" : "other");
      mark("path",{d:"M"+a+" 8 C"+a+" 87 "+b+" 65 "+b+" 140"},kind);
      mark("line",{x1:b,x2:b,y1:137,y2:145},kind);
    }
    positions.forEach((p,i)=>{ if (i!==pick) trace(i); });
    trace(pick);
    const id=subjects[pick].split(":").at(-1);
    const message=inGroup===1 ? "It is the only profile here."
      : inGroup===2 ? "It shares the group with profile "+selector.options[ids.findIndex((g,i)=>g===group&&i!==pick)].text+"."
      : "It shares the group with "+count(inGroup-1)+" other profiles.";
    set("transfer-result","Profile "+id+" reaches group "+count(group)+" in the new workspace. "+message);
  }
  for (const input of [selector,bits]) input.addEventListener("change",paint);
  paint();
}
