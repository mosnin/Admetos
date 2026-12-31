import { InlineAction } from "../../components/actions";
import { useId, useState, useRef, useEffect } from "react";
import type { Member, Team } from "../../client/types";
import { FilterMenu } from "../../components/data";
import { Avatar, InputField, inputCls } from "../../components/ui";
import { useResource } from "../../lib/data";
import { useShell } from "../../shell";

export function personCard(m: Member, teams: Team[]) {
  const unit = teams.filter((t) => m.teams.includes(t.id)).map((t) => t.name);
  return [m.email, m.role, ...unit.slice(0, 3), unit.length > 3 ? "+" + (unit.length - 3) : ""].filter(Boolean).join(" · ");
}
export function candidates(members: Member[], recent: string[], value: string, me?: string) {
  const q = value.trim().toLocaleLowerCase();
  const shown = members.filter((m) => !m.invited && m.id.startsWith("usr_") && m.id !== me);
  if (!q) return recent.flatMap((id) => shown.filter((m) => m.id === id)).slice(0, 3);
  const rank = (m: Member) => {
    const name = m.name.toLocaleLowerCase(),
      mail = m.email?.toLocaleLowerCase() || "";
    if (name === q || mail === q) return 0;
    if (name.startsWith(q) || mail.startsWith(q)) return 1;
    if (name.split(/\s+/).some((x) => x.startsWith(q))) return 2;
    if (name.includes(q) || mail.includes(q)) return 3;
    return 4;
  };
  return shown
    .filter((m) => rank(m) < 4)
    .sort((a, b) => rank(a) - rank(b) || Number(recent.includes(b.id)) - Number(recent.includes(a.id)))
    .slice(0, 6);
}
export function PersonPicker({
  directory,
  find,
  setFind,
  who,
  pick,
  omit,
  addMore = false,
}: {
  directory?: { members: Member[]; teams: Team[] };
  find: string;
  setFind: (s: string) => void;
  who: string;
  pick: (userId: string) => void;
  omit: string[];
  addMore?: boolean;
}) {
  const { viewer } = useShell(),
    id = useId(),
    input = useRef<HTMLInputElement>(null);
  const [active, focus] = useState(-1),
    [dismissed, dismiss] = useState(false);
  const contacts = useResource("files:recent-people", (c) => c.files({ op: "recentPeople" }));
  const recent = contacts.error ? [] : (contacts.data?.users.filter((s) => !omit.includes(s)) ?? []);
  const roster = (directory?.members ?? []).filter((m) => !m.invited && m.id !== viewer?.person.id && m.id.startsWith("usr_"));
  const matches = who || dismissed ? [] : candidates(roster, recent, find);
  const selected = roster.find((m) => m.id === who);
  const choose = (m?: Member) => {
    focus(-1);
    pick(m?.id ?? "");
    setFind(addMore ? "" : m?.name || m?.email || "");
    if (addMore) input.current?.focus();
    dismiss(false);
  };
  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (active !== -1) document.getElementById(id + active)?.scrollIntoView({ block: "nearest" });
  }, [active, id]);
  return (
    <div className="files-person-finder">
      <div>
        <InputField
          className={inputCls}
          ref={input}
          value={find}
          onChange={(e) => {
            setFind(e.target.value);
            if (who) pick("");
            dismiss(false);
            focus(-1);
          }}
          role="combobox"
          aria-expanded={!!matches.length}
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={matches[active] ? id + active : undefined}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (dismissed && e.key === "ArrowDown") {
              e.preventDefault();
              dismiss(false);
              return;
            }
            if (!matches.length) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              e.preventDefault();
              focus(-1);
              dismiss(true);
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              focus(e.key === "ArrowUp" ? (active < 1 ? matches.length - 1 : active - 1) : (active + 1) % matches.length);
            }
            if (e.key === "Enter" && (matches[active] || (find.trim() && matches.length === 1))) {
              e.preventDefault();
              choose(matches[active] ?? matches[0]);
            }
          }}
          aria-label="Find a person"
          placeholder="Name or email"
          autoComplete="off"
          spellCheck={false}
        />
        {selected ? (
          <InlineAction
            type="button"
            className="files-link"
            onClick={() => {
              choose();
              input.current?.focus();
            }}
          >
            Change person
          </InlineAction>
        ) : (
          roster.length > 0 && (
            <FilterMenu
              label="Person"
              value={who}
              onChange={(v) => choose(roster.find((m) => m.id === v))}
              options={[
                { value: "", label: "Choose a person" },
                ...roster.map((m) => ({ value: m.id, label: m.name + (m.email ? " · " + m.email : "") })),
              ]}
            />
          )
        )}
      </div>
      {!!matches.length && !find.trim() && <h4>Recently shared with</h4>}
      <ul id={id} role="listbox" aria-label="People" hidden={!matches.length}>
        {matches.map((m, i) => (
          <li id={id + i} key={m.id} role="option" aria-selected={i === active} onClick={() => choose(m)}>
            <Avatar actor={{ type: "user", name: m.name || m.email }} size={30} />
            <div>
              <strong>{m.name || m.email}</strong>
              <small>{personCard(m, directory?.teams ?? [])}</small>
            </div>
          </li>
        ))}
      </ul>
      {find.trim() && !selected && !matches.length && directory && !dismissed && <small>No matching workspace members.</small>}
      {selected && <small>{personCard(selected, directory?.teams ?? [])}</small>}
    </div>
  );
}
