import { createRoot } from "react-dom/client";
import { useState } from "react";
import ImageAccordion from "../../platform/apps/web/src/apollo/bencho/image-accordion";
import features from "../../content/spotlights.json";

const stage = document.querySelector<HTMLElement>(".showpiece")!;
const heading = stage.querySelector("h1")!;
const description = stage.querySelector("p")!;
const titleImage = stage.querySelector<HTMLImageElement>(".showpiece-image")!;
const [primary, secondary] = stage.querySelectorAll<HTMLAnchorElement>(".showpiece-actions a");
const thumbs = [features[0]!, features[1]!, features[2]!, features[3]!, features[4]!] as const;

function Spotlight() {
  const [at, activate] = useState(0);
  function select(index: number) {
    const feature = features[index]!;
    activate(index);
    titleImage.src = feature.src;
    titleImage.alt = feature.alt;
    heading.replaceChildren(...feature.title.map(line => {
      const span = document.createElement("span");
      span.textContent = line + " ";
      return span;
    }));
    description.textContent = feature.description;
    primary!.href = feature.href;
    primary!.firstChild!.textContent = feature.action;
    secondary!.href = feature.path;
    secondary!.firstChild!.textContent = feature.more;
    stage.dataset.slide = String(index);
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      for (const element of [titleImage, heading, description]) {
        element.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 200, easing: "cubic-bezier(.165,.84,.44,1)" });
      }
    }
  }
  return <>
    <span aria-live="polite" className="spotlight-label">{features[at]!.name}</span>
    <ImageAccordion photos={thumbs} active={at} onChange={select}/>
  </>;
}
createRoot(document.getElementById("feature-control")!).render(<Spotlight/>);
