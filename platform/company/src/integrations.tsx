import { ChevronRight, Search, WorkspacePlug } from "../../apps/web/.apollo/build/controls";
import { InputField, Select as ChoiceField } from "../../apps/web/src/components/fields";
import { RowAction, PanelAction } from "../../apps/web/src/components/actions";
import { useEffect, useState } from "react";
import { supported } from "./model";
import { root, example, integrations as act, issue } from "./api";
const norm = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");
export const brand = (slug: string) => supported[norm(slug)] || label(slug);
export function Logo({ slug }: { slug: string }) {
  const id = norm(slug);
  return supported[id] ? (
    <img
      className={
        ["github", "linear", "vercel"].includes(id) ? "mark invert" : "mark"
      }
      alt=""
      width="26"
      height="26"
      src={new URL(id + ".svg", root).href}
    />
  ) : (
    <WorkspacePlug aria-hidden />
  );
}

type Catalog = {
  accounts: { id: string; slug: string }[];
  catalog: { id: string; name: string; slug: string }[];
};
type Field = { name: string; label: string; required: boolean; type: string };
type Types = {
  choices: { slug: string; name: string; fields: Field[] }[];
  active: { id: string; slug: string }[];
};
const label = (s: string) =>
  s.replaceAll("_", " ").replace(/^./, (x) => x.toUpperCase());
export function Integrations({
  create,
  reload,
}: {
  create: (type: string) => void;
  reload: () => Promise<void>;
}) {
  const [message, tell] = useState("");
  const [list, set] = useState<Catalog>(),
    [query, search] = useState(""),
    [error, fail] = useState(false);
  const [account, show] = useState(""),
    [triggers, replace] = useState<Types>(),
    [type, pick] = useState(""),
    [busy, lock] = useState(false);
  const [revision, refresh] = useState(0);
  const selected = triggers?.choices.find((t) => t.slug === type);
  useEffect(() => {
    let ignore = false;
    act(account ? { op: "triggers", account } : { op: "list" })
      .then((response) => {
        if (ignore) return;
        fail(false);
        if (account) replace(response as Types);
        else set(response as Catalog);
      })
      .catch(() => {
        if (!ignore) fail(true);
      });
    return () => {
      ignore = true;
    };
  }, [account, revision]);
  async function run(op: Record<string, unknown>) {
    if (busy) return;
    tell("");
    lock(true);
    fail(false);
    try {
      const result = (await act(op)) as { url?: string };
      if (result.url) {
        location.assign(result.url);
        return;
      }
      if (op.op === "test") {
        await reload();
        tell("Test run recorded.");
      }
      if (op.op === "link") {
        search("");
        tell("Connected " + brand(String(op.config)) + ".");
      }
      pick("");
      refresh((x) => x + 1);
    } catch (e) {
      tell(issue(e));
    } finally {
      lock(false);
    }
  }
  const feedback = error ? (
    <p role="alert">
      Couldn’t verify the connection.{" "}
      <RowAction onClick={() => {fail(false); refresh((x) => x + 1);}}>Check again</RowAction>
    </p>
  ) : message ? (
    <p role="status">{message}</p>
  ) : null;
  const active = list?.accounts.find((a) => a.id === account);
  if (active)
    return (
      <section className="detail">
        <PanelAction
          tone="secondary"
          onClick={() => {
            show("");
            tell("");
            replace(undefined);
            pick("");
          }}
        >
          All integrations
        </PanelAction>
        <h2 className="cluster">
          <Logo slug={active.slug} />
          {brand(active.slug)}
        </h2>
        {feedback}
        {triggers ? (
          <>
            <h3>Active triggers</h3>
            {triggers.active.length ? (
              triggers.active.map((t) => (
                <div key={t.id} className="row">
                  <span>
                    {triggers.choices.find((x) => x.slug === t.slug)?.name ??
                      label(t.slug)}
                  </span>
                  {example && (
                    <>
                      <PanelAction
                        tone="secondary"
                        onClick={() =>
                          create(
                            "com.admetos.preview." + account + "." + t.slug,
                          )
                        }
                      >
                        Add agent
                      </PanelAction>
                      <PanelAction
                        tone="secondary"
                        disabled={busy}
                        onClick={() =>
                          run({ op: "test", account, instance: t.id })
                        }
                      >
                        Test event
                      </PanelAction>
                    </>
                  )}
                  <PanelAction
                    tone="secondary"
                    disabled={busy}
                    onClick={() =>
                      run({ op: "disable", account, instance: t.id })
                    }
                  >
                    Turn off
                  </PanelAction>
                </div>
              ))
            ) : (
              <p>No active triggers.</p>
            )}
            {triggers.choices.some(
              (x) => !triggers.active.some((t) => t.slug === x.slug),
            ) && (
              <>
                {" "}
                <h3>Add a trigger</h3>
                <ChoiceField
                  aria-label="Event"
                  value={type}
                  onValueChange={(nextValue) => pick(nextValue)}
                >
                  <option value="">Choose an event</option>
                  {triggers.choices
                    .filter(
                      (x) => !triggers.active.some((t) => t.slug === x.slug),
                    )
                    .map((t) => (
                      <option key={t.slug} value={t.slug}>
                        {t.name}
                      </option>
                    ))}
                </ChoiceField>
                {selected &&
                  (selected.fields.some(
                    (f) =>
                      !["boolean", "string", "integer", "number"].includes(
                        f.type,
                      ),
                  ) ? (
                    <p>This event needs additional setup in Composio.</p>
                  ) : (
                    <form
                      key={type}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const form = new FormData(e.currentTarget);
                        const values = Object.fromEntries(
                          selected.fields.flatMap((f) => {
                            const v = form.get(f.name);
                            return v === "" || v == null
                              ? []
                              : [
                                  [
                                    f.name,
                                    f.type === "boolean"
                                      ? v === "true"
                                      : f.type === "string"
                                        ? v
                                        : Number(v),
                                  ],
                                ];
                          }),
                        );
                        run({ op: "enable", account, slug: type, values });
                      }}
                    >
                      {selected.fields.map((f) => (
                        <label key={f.name}>
                          {label(f.label)}
                          {f.type === "boolean" ? (
                            <ChoiceField name={f.name}>
                              <option value="true">Yes</option>
                              <option value="false">No</option>
                            </ChoiceField>
                          ) : (
                            <InputField
                              required={f.required}
                              name={f.name}
                              type={f.type === "string" ? "text" : "number"}
                              step={f.type === "integer" ? 1 : "any"}
                            />
                          )}
                        </label>
                      ))}
                      <PanelAction tone="primary" disabled={busy}>
                        Enable trigger
                      </PanelAction>
                    </form>
                  ))}
              </>
            )}
          </>
        ) : (
          !error && <p>Checking triggers…</p>
        )}
      </section>
    );
  const hit = (a: { name?: string; slug: string }) =>
    [brand(a.slug), a.slug, a.name]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase().trim());
  const connected = list?.accounts.filter(hit) || [];
  const available =
    list?.catalog.filter(
      (a) => !list.accounts.some((x) => x.slug === a.slug) && hit(a),
    ) || [];
  return (
    <section>
      <label className="search">
        <Search aria-hidden />
        <InputField
          value={query}
          placeholder="Search integrations"
          aria-label="Search integrations"
          onChange={(e) => search(e.target.value)}
        />
      </label>
      {feedback}
      {!list && !error ? (
        <p>Loading integrations…</p>
      ) : (
        <>
          {connected.length > 0 && (
            <>
              <h2>Connected</h2>
              <div className="catalog">
                {connected.map((a) => (
                  <RowAction
                    className="service"
                    key={a.id}
                    onClick={() => {
                      show(a.id);
                      tell("");
                    }}
                  >
                    <Logo slug={a.slug} />
                    <strong>{brand(a.slug)}</strong>
                    <small>Triggers</small>
                    <ChevronRight aria-hidden />
                  </RowAction>
                ))}
              </div>
            </>
          )}
          {available.length > 0 && (
            <>
              <h2>Available</h2>
              <div className="catalog">
                {available.map((a) => (
                  <div className="service" key={a.id}>
                    <Logo slug={a.slug} />
                    <strong>{supported[norm(a.slug)] || a.name}</strong>
                    <PanelAction
                      tone="secondary"
                      aria-label={"Connect " + brand(a.slug)}
                      disabled={busy}
                      onClick={() => run({ op: "link", config: a.id })}
                    >
                      Connect
                    </PanelAction>
                  </div>
                ))}
              </div>
            </>
          )}
          {!available.length && !connected.length && !error && (
            <p>No matching integrations.</p>
          )}
        </>
      )}
    </section>
  );
}
