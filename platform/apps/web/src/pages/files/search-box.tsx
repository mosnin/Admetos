import { Search as JigSearch, SlidersHorizontal as JigSlidersHorizontal } from "@orbit/core/icons";
import { IconAction, RowAction } from "../../components/actions";
import { InputField } from "../../components/ui";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { parseSearch, searchText, types } from "../../lib/files-search";
import { AdvancedSearch, memberNames, useMembers } from "./find";
import { SymbolIcon } from "./symbol";
import "./search-box.css";

export function visibleQuery(value: string) {
  const hidden: string[] = [];
  const display = value
    .replace(/"[^"]*"|\S+/g, (word) => {
      if (
        /^(?:within:fld_[A-Za-z0-9]{16,40}|(?:from|to|sharedby):usr_[A-Za-z0-9]{1,64}|via:(?:direct|folder|either)|in:trash|label:lbl_[a-zA-Z0-9]{16,40}|option:\S+)$/i.test(
          word,
        ) &&
        (!word.startsWith("option:") || hidden.some((w) => w.startsWith("label:")))
      ) {
        hidden.push(word);
        return "";
      }
      return word;
    })
    .trim();
  return { display, hidden };
}

type Hint = { name: string; kind: "person" | "type"; action: string; next: string };
export function searchHints(input: string, hidden: string[], members: { id: string; name: string | null; email: string }[]) {
  const options: Hint[] = [];
  const match = /(?:^|\s)(from:|to:|sharedby:|@|type:)?([^\s:"]*)$/i.exec(input);
  if (!match || input.split('"').length % 2 === 0) return options;
  const prefix = match[1]?.toLowerCase(),
    needle = match[2]!.toLowerCase();
  if (!prefix && needle.length < 2) return options;
  const start = input.slice(0, match.index);
  const { query, filters = {} } = parseSearch([start, ...hidden].join(" "), true);
  if (!prefix || prefix === "type:") {
    for (const [key, name] of Object.entries(types)) {
      if (!key.startsWith(needle) && !name.toLowerCase().startsWith(needle)) continue;
      const next = searchText(query, { ...filters, type: key as keyof typeof types });
      options.push({ kind: "type", name, action: "File type", next });
    }
  }
  if (prefix !== "type:") {
    const names = memberNames(members);
    for (const m of members) {
      if (!/^usr_[a-zA-Z0-9]{1,64}$/.test(m.id)) continue;
      const name = names[m.id]!;
      if (![...name.split(/\s+/), m.email].some((w) => w?.toLowerCase().startsWith(needle))) continue;
      if (!prefix || prefix === "@" || prefix === "from:")
        options.push({ kind: "person", name, action: "Added by", next: searchText(query, { ...filters, by: undefined, creator: m.id }) });
      if (filters.in !== "trash" && (!prefix || prefix === "@" || prefix === "to:"))
        options.push({ kind: "person", name, action: "Shared with", next: searchText(query, { ...filters, recipient: m.id }) });
      if (filters.in !== "trash" && (!prefix || prefix === "@" || prefix === "sharedby:"))
        options.push({ kind: "person", name, action: "Shared by", next: searchText(query, { ...filters, sharedBy: m.id }) });
      if (options.length >= 8) break;
    }
  }
  const current = parseSearch([input, ...hidden].join(" "), true);
  const canonical = searchText(current.query, current.filters ?? {});
  return options.filter((o) => o.next.length <= 200 && o.next !== canonical).slice(0, 8);
}

export function FileSearch({ value, onSearch }: { value: string; onSearch: (q: string) => void }) {
  const members = useMembers(),
    uid = useId();
  const { display, hidden } = visibleQuery(value);
  const [text, setText] = useState(display);
  const full = [text.trim(), ...hidden].filter(Boolean).join(" ");
  const [advanced, showAdvanced] = useState(false),
    [active, highlight] = useState(-1);
  const [show, offer] = useState(false),
    [composing, compose] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const search = useRef(onSearch);
  useLayoutEffect(() => { search.current = onSearch; });
  const hints = show && !composing ? searchHints(text, hidden, members) : [];
  const selected = active >= 0 && hints[active] ? active : -1;
  const close = () => {
    offer(false);
    highlight(-1);
  };
  function apply(q: string) {
    close();
    setText(visibleQuery(q).display);
    onSearch(q);
  }
  const [query, track] = useState(value);
  if (query !== value) {
    track(value);
    setText(display);
  }
  useEffect(() => {
    if (composing || text.trim() === display) return;
    const timer = setTimeout(() => search.current(full), 240);
    return () => clearTimeout(timer);
  }, [text, display, full, composing]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (
        e.key !== "/" ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector("dialog[open]")
      )
        return;
      if ((e.target as Element)?.closest?.("input:not([type=checkbox],[type=button],[type=radio]),textarea,[contenteditable=true]")) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  useEffect(() => {
    if (selected !== -1) document.getElementById(uid + selected)?.scrollIntoView({ block: "nearest" });
  }, [selected, uid]);
  return (
    <>
      <form
        role="search"
        className="files-search"
        onSubmit={(e) => {
          e.preventDefault();
          if (!composing) apply(selected !== -1 ? hints[selected]!.next : full);
        }}
      >
        <JigSearch aria-hidden size={20} />
        <InputField
          type="search"
          aria-label="Search in Files"
          placeholder={
            hidden.some((w) => w.toLowerCase() === "in:trash")
              ? "Search names in Trash"
              : hidden.some((w) => w.startsWith("within:"))
                ? "Search this folder and subfolders"
                : "Search in Files"
          }
          value={text}
          ref={input}
          aria-controls={hints.length ? uid : undefined}
          aria-autocomplete="list"
          aria-activedescendant={selected === -1 ? undefined : uid + selected}
          maxLength={Math.max(1, 200 - hidden.reduce((n, w) => n + w.length + 1, 0))}
          autoComplete="off"
          onChange={(e) => {
            setText(e.target.value);
            highlight(-1);
            offer(true);
          }}
          onCompositionStart={() => compose(true)}
          onCompositionEnd={() => compose(false)}
          onBlur={close}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              if (hints.length) close();
              else apply("");
            }
            if (hints.length && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
              e.preventDefault();
              highlight(e.key === "ArrowUp" ? (selected <= 0 ? hints.length - 1 : selected - 1) : (selected + 1) % hints.length);
            }
          }}
        />
        {full ? (
          <IconAction
            type="button"
            className="files-glyph"
            aria-label="Clear search"
            onClick={() => {
              apply("");
              input.current?.focus();
            }}
          >
            ×
          </IconAction>
        ) : (
          <kbd aria-hidden>/</kbd>
        )}
        <RowAction
          type="button"
          aria-label="Filters for advanced search"
          aria-haspopup="dialog"
          className="files-open-advanced"
          onClick={() => showAdvanced(true)}
        >
          <JigSlidersHorizontal aria-hidden size={18} />
          <span>Filters</span>
        </RowAction>
        {hints.length > 0 && (
          <ul id={uid} aria-label="Suggested search filters" role="listbox" className="files-completion">
            {hints.map(({ action, name, kind, next }, i) => (
              <li
                id={uid + i}
                key={next}
                role="option"
                aria-selected={selected === i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => apply(next)}
              >
                <SymbolIcon name={kind === "type" ? "filters" : "people"} size={18} />
                <span>{action}</span> <b dir="auto">{name}</b>
              </li>
            ))}
          </ul>
        )}
      </form>
      {advanced && (
        <AdvancedSearch
          value={full}
          close={() => showAdvanced(false)}
          apply={(q) => {
            apply(q);
            showAdvanced(false);
          }}
        />
      )}
    </>
  );
}
