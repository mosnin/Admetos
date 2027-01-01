import { History as JigHistory, X as JigX } from "@orbit/core/icons";
import { IconAction, InlineAction, RowAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import type { RecoveryCommand, VersionReview as Page } from "@admetos/contracts";
import { Button, Input, Select } from "../../components/ui";
import { stamp } from "../../lib/format";
import { useResource } from "../../lib/data";
import { displayBytes } from "./formats";
import "./version-review.css";

type PageStart = Page["before"];
type Filter = Extract<RecoveryCommand, { op: "reviewVersions" }>["filter"];
export type OpenVersion = (id: string, version: string) => void;

export function VersionReview({ tick, open, close }: { tick: number; open: OpenVersion; close: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [name, search] = useState("");
  const [term, type] = useState("");
  const [pages, navigate] = useState<PageStart[]>([]);
  const before = pages.at(-1);
  const result = useResource(
    "files:old-versions:" + JSON.stringify([filter, name, before, tick]),
    (c) => c.files({ op: "reviewVersions", filter, name, ...(before ? { before } : {}) }),
    "fresh",
  );
  const data = result.data;
  const { reload } = result;
  useEffect(() => {
    const check = () => {
      if (!document.hidden) reload();
    };
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) check();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", back);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", back);
    };
  }, [reload]);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, [pages.length]);
  const apply = (value: string, mode: Filter) => {
    navigate([]);
    search(value.trim());
    setFilter(mode);
  };
  return (
    <section aria-label="Older versions" className="files-old-versions" id="files-review-versions">
      <div className="files-old-heading">
        <JigHistory aria-hidden size={18} />
        <h3 tabIndex={-1} ref={heading}>
          Older versions
        </h3>
        <IconAction className="files-glyph" type="button" title="Close review" aria-label="Close version review" onClick={close}>
          <JigX aria-hidden size={16} />
        </IconAction>
      </div>
      <p>
        Only versions you can open outside Trash appear here, largest first. Open a version to check its references and retention in
        Details.
      </p>
      <form
        className="files-old-filters"
        onSubmit={(e) => {
          e.preventDefault();
          apply(term, filter);
        }}
      >
        <Input
          type="search"
          aria-label="Filter versions by file name"
          placeholder="File name"
          maxLength={120}
          value={term}
          onChange={(e) => {
            type(e.target.value);
            if (!e.target.value) apply("", filter);
          }}
        />
        <Select aria-label="Version retention" value={filter} onValueChange={(nextValue) => apply(term, nextValue as Filter)}>
          <option value="all">All older versions</option>
          <option value="ordinary">Not kept</option>
          <option value="kept">Kept or held for undo</option>
        </Select>
        <Button size="sm" type="submit">
          Find versions
        </Button>
        {(filter !== "all" || name || term) && (
          <InlineAction
            type="button"
            className="files-link"
            onClick={() => {
              type("");
              apply("", "all");
            }}
          >
            Clear
          </InlineAction>
        )}
      </form>
      {result.error ? (
        <p role="alert">
          Couldn’t verify access to these versions.{" "}
          <Button size="sm" onClick={reload}>
            Retry
          </Button>
        </p>
      ) : !data ? (
        <p role="status">Checking older versions…</p>
      ) : (
        <>
          <p role="status" className="files-old-count">
            {data.items.length
              ? (name ? "Matches for “" + name + "” · " : "") +
                "Page " +
                (pages.length + 1) +
                " · " +
                data.items.length +
                (data.items.length === 1 ? " version" : " versions")
              : name || filter !== "all"
                ? "No matching versions."
                : pages.length
                  ? "No more older versions."
                  : "No older versions to review."}
          </p>
          {!!data.items.length && (
            <>
              <div aria-hidden className="files-old-row files-old-labels">
                <span>File and revision</span>
                <span>Saved</span>
                <span>File size</span>
                <span>Unique storage</span>
              </div>
              <ul>
                {data.items.map((v) => (
                  <li key={v.version} className="files-old-row">
                    <div>
                      <RowAction
                        type="button"
                        className="files-old-open"
                        data-storage-version={v.version}
                        onClick={() => open(v.id, v.version)}
                      >
                        <b dir="auto">{v.name}</b>
                        <span>
                          Version {v.number} of {v.current}
                        </span>
                      </RowAction>
                      {(v.readOnly || v.kept || v.undo) && (
                        <small>
                          {[v.kept ? "Kept" : "", v.undo ? "Undo until " + stamp(v.undo) : "", v.readOnly ? "View only" : ""]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      )}
                    </div>
                    <time dateTime={v.at}>{stamp(v.at)}</time>
                    <span className="tabular" title={v.bytes.toLocaleString() + " bytes"}>
                      <i>Size </i>
                      {displayBytes(v.bytes)}
                    </span>
                    <span className="tabular">
                      {(v.exclusive !== 0 || !v.bytes) && <i>Unique </i>}
                      {v.exclusive === undefined ? "—" : !v.exclusive && v.bytes ? "Shared bytes" : displayBytes(v.exclusive)}
                    </span>
                  </li>
                ))}
              </ul>
              <p>
                Unique storage counts bytes used only by this version. Shared bytes stay in storage while another copy exists. A dash means
                the estimate is unavailable. Retention and access rules may prevent removal.
              </p>
            </>
          )}
          {(pages.length > 0 || !!data.before) && (
            <div className="files-old-pages">
              <Button size="sm" disabled={!pages.length} onClick={() => navigate(pages.slice(0, -1))}>
                Previous page
              </Button>
              <Button size="sm" disabled={!data.before} onClick={() => navigate([...pages, data.before])}>
                Next page
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
