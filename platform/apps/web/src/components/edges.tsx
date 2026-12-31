import "../styles/progressive-blur.css";

export function Edges() {
  return (["top","bottom"] as const).map(side => (
    <div key={side} className={`progressive-blur ${side}-blur`} aria-hidden="true">
      {Array.from({length:8}, (_,i) => <div key={i} className={`layer blur-${i+1}`} />)}
    </div>
  ));
}
