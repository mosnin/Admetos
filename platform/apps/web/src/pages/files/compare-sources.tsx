import { ExternalLink as JigExternalLink } from "@orbit/core/icons";
import type { CitedFile, SourcePassage } from "@admetos/contracts";
import { Button } from "../../components/ui";
import { locationLabel } from "./citation";
import { sharedQuotes, valuesIn } from "./compare-quotes";
import "./compare-sources.css";

type Props = {
  sources: CitedFile[];
  link: (src: CitedFile, p: SourcePassage) => string;
  focus?: ((id: string) => void) | undefined;
};

export function CompareSources({ sources, link, focus }: Props) {
  const shared = sharedQuotes(sources);
  const rows = sources.map((s) => ({ s, ...valuesIn(s.passages) }));
  const hasValues = rows.some((row) => row.dates.size || row.amounts.size);
  const reference = (source: CitedFile, p: SourcePassage, label: string) => (
    <a
      key={label}
      href={link(source, p)}
      target="_blank"
      rel="noopener noreferrer"
      title={p.quote}
      aria-label={label + " · " + source.name + " v" + source.number + " · " + locationLabel(p)}
    >
      <bdi>{label}</bdi>
      <JigExternalLink aria-hidden size={12} />
    </a>
  );
  const group = (s: CitedFile, label: string, items: Map<string, SourcePassage>) =>
    items.size ? (
      <div className="files-quote-values">
        <span>{label}</span>
        {[...items].map(([v, p]) => reference(s, p, v))}
      </div>
    ) : null;
  return (
    <section className="files-source-compare" aria-label="Source comparison">
      <p>Open a passage or figure to check it in the original version.</p>
      {shared.length > 0 && (
        <details>
          <summary>Identical passages in multiple files ({shared.length})</summary>
          {shared.map(([phrase, files]) => (
            <article key={phrase}>
              <div dir="auto">{phrase}</div>
              <div className="files-quote-values">
                {[...files].map(([id, { source, passage }]) => (
                  <span key={id}>{reference(source, passage, source.name + " v" + source.number)}</span>
                ))}
              </div>
            </article>
          ))}
        </details>
      )}
      <div className="files-source-rows" data-values={hasValues}>
        <div className="files-source-row headings" aria-hidden="true">
          <span>Source</span>
          <span>Matching passages</span>
          {hasValues && <span>Dates and amounts</span>}
        </div>
        {rows.map(({ s, dates, amounts }) => (
          <article key={s.id} className="files-source-row" aria-label={s.name + " v" + s.number}>
            <div>
              <bdi>{s.name}</bdi>
              <p>
                Version {s.number}
                {s.partial ? " · Partial" : ""}
              </p>
              {focus && (
                <Button variant="ghost" size="sm" onClick={() => focus(s.id)} aria-label={"Ask about this file · " + s.name}>
                  Ask about this
                </Button>
              )}
            </div>
            <div>
              {s.passages.map((p, i) => (
                <div key={i} className="files-compare-passage">
                  <div dir="auto">{p.quote}</div>
                  {reference(s, p, locationLabel(p))}
                </div>
              ))}
              {!s.passages.length && (
                <p>{s.kind === "unreadable" ? "No readable text" : s.partial ? "No match in the part checked" : "No matching passage"}</p>
              )}
            </div>
            {hasValues && (
              <div className="files-quote-highlights">
                {group(s, "Dates", dates)}
                {group(s, "Amounts", amounts)}
                {!dates.size && !amounts.size && <p>None identified</p>}
              </div>
            )}
          </article>
        ))}
      </div>
      {hasValues && <p>Dates, currency amounts and percentages are copied as written. Some formats may be missed.</p>}
    </section>
  );
}
