import { ChevronRight as JigChevronRight, Search as JigSearch } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { InputField } from "../../components/ui";
import { useEffect, useState } from "react";
import type { DriveItem, DriveSpaceChoice } from "../../client/types";
import { useResource } from "../../lib/data";
import { SymbolIcon } from "./symbol";
import { useOrganizer } from "./organizer";

type Choice = { item: DriveItem; via: "Starred" | "Recent" | "Match" };
export function Destinations({
  origin,
  across,
  exclude,
  select,
  disabled,
}: {
  origin: DriveSpaceChoice;
  across: boolean;
  exclude: string[];
  select: (f: DriveItem) => void;
  disabled: boolean;
}) {
  const [input, type] = useState("");
  const [query, search] = useState("");
  const [show, expand] = useState(false);
  const { rootName } = useOrganizer();
  useEffect(() => {
    const timer = setTimeout(() => search(input.trim()), 180);
    return () => clearTimeout(timer);
  }, [input]);
  const locations = useResource("files:destination:" + query, async (client) => {
    const browse = { sort: "default" as const, ascending: true, filters: { type: "folder" as const } };
    const found: Choice[] = [];
    if (query) {
      const data = await client.drive({ view: "search", query, browse });
      found.push(...data.items.map((item) => ({ item, via: "Match" as const })));
    } else {
      const [starred, recent] = await Promise.all([client.drive({ view: "starred", browse }), client.drive({ view: "recent", browse })]);
      found.push(
        ...starred.items.map((item) => ({ item, via: "Starred" as const })),
        ...recent.items.map((item) => ({ item, via: "Recent" as const })),
      );
    }
    const seen = new Set<string>();
    return found.filter(({ item }) => {
      if (item.kind !== "folder" || item.readOnly || !item.space || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  });
  const choices = locations.data?.filter(({ item }) => (across || item.space === origin) && !exclude.includes(item.id)) ?? [];
  return (
    <div className="files-destinations">
      <label>
        <JigSearch aria-hidden size={16} />
        <InputField
          type="search"
          value={input}
          maxLength={160}
          autoComplete="off"
          aria-label="Find a destination"
          placeholder="Find a folder"
          onChange={(e) => {
            type(e.target.value);
            expand(true);
          }}
          onFocus={() => expand(true)}
        />
        <RowAction
          type="button"
          disabled={disabled}
          aria-label="Recent and starred destinations"
          aria-expanded={show}
          onClick={() => expand(!show)}
        >
          <SymbolIcon name={show ? "down" : "right"} size={16} />
        </RowAction>
      </label>
      {show && (
        <div>
          {query !== input.trim() || locations.status === "loading" ? (
            <small>Finding folders…</small>
          ) : !choices.length ? (
            <small>{query ? "No writable folders found." : "Star or visit a folder to see it here."}</small>
          ) : (
            choices.map(({ item, via }) => (
              <RowAction
                disabled={disabled}
                type="button"
                key={item.id}
                onClick={() => {
                  select(item);
                  expand(false);
                  type("");
                }}
              >
                <SymbolIcon name={via === "Starred" ? "star" : via === "Recent" ? "recent" : "folder"} size={16} />
                <span>
                  <b dir="auto">{item.name}</b>
                  <small>{[rootName(item), item.parentName, via].filter(Boolean).join(" / ")}</small>
                </span>
                <JigChevronRight aria-hidden size={13} />
              </RowAction>
            ))
          )}
        </div>
      )}
    </div>
  );
}
