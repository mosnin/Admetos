import { useDestination } from "./destination";
import { useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import Aspect, { SHAPES } from "../apollo/bencho/aspect";
import LabelInput from "../apollo/bencho/label-input";
import { LocalActions } from "./actions";

const ratios = ["4:3", "1:1", "3:4"];

export default function Marketer() {
  const { workspace, localArtwork } = useDestination();
  const [frame, choose] = useState(1);
  const [headline, edit] = useState("");
  const [art, picture] = useState<{ src: string; name: string }>();
  const [issue, warn] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<FileReader | null>(null);
  function load(file?: File) {
    if (!file) return;
    active.current?.abort();
    warn("");
    if (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size > 8 * 1024 ** 2) {
      warn("Choose a JPEG, PNG or WebP image up to 8 MB.");
      return;
    }
    const reader = active.current = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string" && reader === active.current) picture({ src: reader.result, name: file.name });
    };
    reader.onerror = () => warn("This image couldn’t be read. Choose a different one.");
    reader.readAsDataURL(file);
  }
  const copy = headline.trim() && [
    "Creative brief", headline.trim(), "",
    "Format · " + SHAPES[frame]!.label + " (" + ratios[frame] + ")",
    "Artwork · " + (art?.name || "Choose an original asset"),
    "Confirm usage rights, crop and text before publishing.",
  ].join("\n");
  return <section className="creative-room product-form">
    <header><h2>Check a crop</h2><span aria-live="polite">{ratios[frame]}</span></header>
    <div className="creative-canvas">
      <Aspect at={frame} onChange={choose}>
        <img src={art?.src || localArtwork || (workspace ? "/brand-mark-96.png" : "/editorial/scene-3.jpg")} alt={art ? "Local preview" : "Sample artwork"}
          onError={() => { if (art) {picture(undefined); warn("This file isn’t a readable image.");} }}/>
        <strong>{headline.trim() || "Your headline"}</strong>
      </Aspect>
      <button type="button" className="orbit-button" data-variant="outline" data-size="sm"
        onClick={() => picker.current?.click()}><ImagePlus size={15}/>{art ? "Change image" : "Use your image"}</button>
      <input ref={picker} hidden type="file" accept="image/png,image/jpeg,image/webp"
        onChange={e => {load(e.currentTarget.files?.[0]); e.currentTarget.value="";}}/>
      {issue && <p role="alert">{issue}</p>}
    </div>
    <LabelInput label="Headline" autoComplete="off" value={headline} maxLength={48} onChange={edit}/>
    <p>Preview on this device. Save a text brief with the crop and headline. The picture stays out of the file.</p>
    <LocalActions value={copy} name="creative-brief.txt" copy="Copy brief"
      reset={() => {active.current?.abort(); picture(undefined);edit("");choose(1);warn("");}}/>
  </section>;
}
