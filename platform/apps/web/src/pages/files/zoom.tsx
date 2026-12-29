import { Button } from "../../components/ui";

export function Zoom({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <div className="inline-flex items-center gap-0.5">
      <Button size="sm" variant="ghost" aria-label="Zoom out" disabled={value <= 0.5} onClick={() => onChange(value - 0.25)}>
        −
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={Math.round(value * 100) + "% · Reset zoom"}
        title="Reset zoom"
        className="tabular"
        onClick={() => onChange(1)}
      >
        {Math.round(value * 100)}%
      </Button>
      <Button size="sm" variant="ghost" aria-label="Zoom in" disabled={value >= 3} onClick={() => onChange(value + 0.25)}>
        +
      </Button>
    </div>
  );
}
