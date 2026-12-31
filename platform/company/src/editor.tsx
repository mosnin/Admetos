import { InputField, CheckField, TextControl, Select as ChoiceField } from "../../apps/web/src/components/fields";
import { PanelAction } from "../../apps/web/src/components/actions";
import { useState } from "react";
import {
  type Agent,
  type Spec,
  type Cloud,
  type Trigger,
  completed,
  ancestors,
  triggerName,
} from "./model";
import { example } from "./api";
function wakeId(w?: Trigger) {
  if (!w) return "manual";
  if (w.kind === "schedule")
    return w.cron === "0 * * * *"
      ? "hour"
      : w.cron === "0 */4 * * *"
        ? "four"
        : /^(\d+) (\d+) \* \* \*$/.test(w.cron)
          ? "daily"
          : "custom";
  if (w.kind === "mention") return w.thread ? "custom" : "mention";
  if (w.kind === "event" && w.type === completed && w.subject) return w.subject;
  if (w.kind === "event" && w.type.startsWith("com.admetos.preview."))
    return w.type;
  return w.subject ? "custom" : w.kind;
}
export function Editor({
  cloud,
  agent: a,
  busy,
  save,
  initial,
}: {
  cloud: Cloud;
  agent?: Agent;
  busy: boolean;
  save: (body: Record<string, unknown>) => void;
  initial?: string;
}) {
  const [key] = useState(() => crypto.randomUUID());
  const [err, error] = useState("");
  const all = cloud.residents;
  const w = a?.wakes[0],
    original = wakeId(w);
  const [wake, set] = useState(initial || original);
  const [advanced, more] = useState(false);
  const times = w?.kind === "schedule" ? w.cron.split(" ") : ["0", "8"];
  const b = a?.budget || {
    turnsPerDay: 100,
    stepsPerTurn: 8,
    toolCallsPerTurn: 6,
    microsPerDay: 5000000,
  };
  const targets = all.filter(
    (x) =>
      x.state !== "stopped" &&
      x.id !== a?.id &&
      (!a || !ancestors(x.id, all).has(a.id)),
  );
  const free = example?.triggers() || [];
  const existing =
    original === "custom" ||
    (original.startsWith("urn:") && !targets.some((x) => x.urn === original)) ||
    (original.startsWith("com.") && !free.some((t) => t.type === original));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        error("");
        const fd = new FormData(e.currentTarget),
          v = (k: string) => String(fd.get(k) || "").trim(),
          n = (k: string) => Number(v(k));
        const event = v("event");
        const tools = v("tools")
          .split(/[,\s]+/)
          .filter(Boolean);
        if (!v("name") || !v("instructions"))
          return error("Enter a name and instructions.");
        if (
          !/^[a-z0-9][a-z0-9-]{0,31}\/[A-Za-z0-9._:-]{1,96}$/.test(v("model"))
        ) {
          more(true);
          return error("Use provider/model for the model name.");
        }
        if (
          tools.length > 64 ||
          tools.some((t) => !/^[a-z][a-z0-9-]*_([a-z0-9_]+|\*)$/.test(t))
        ) {
          more(true);
          return error("Enter up to 64 tool names such as drive_read.");
        }
        if (
          (wake === "event" || wake === "quiet") &&
          !/^com\.admetos\.[a-z0-9_.*-]+$/.test(event)
        )
          return error(
            "Enter an event such as com.admetos.drive.file.created.",
          );
        const [h, m] = v("time").split(":").map(Number);
        const source: Trigger[] =
          wake === "manual"
            ? []
            : wake === "mention"
              ? [{ kind: "mention" }]
              : wake === "daily" || wake === "hour" || wake === "four"
                ? [
                    {
                      kind: "schedule",
                      cron:
                        wake === "daily"
                          ? m + " " + h + " * * *"
                          : wake === "four"
                            ? "0 */4 * * *"
                            : "0 * * * *",
                    },
                  ]
                : wake === "quiet"
                  ? [
                      {
                        kind: "quiet",
                        type: event,
                        afterSeconds: n("minutes") * 60,
                      },
                    ]
                  : wake === "event"
                    ? [{ kind: "event", type: event }]
                    : wake.startsWith("urn:")
                      ? [{ kind: "event", subject: wake, type: completed }]
                      : wake.startsWith("com.")
                        ? [{ kind: "event", type: wake }]
                        : w
                          ? [w]
                          : [];
        const spec: Spec = {
          name: v("name"),
          instructions: v("instructions"),
          wakes: [...source, ...(a?.wakes.slice(1) || [])],
          owner: a?.owner || { kind: "person", sub: cloud.subject },
          model: {
            ...a?.model,
            via: a?.model.via || "admetos",
            model: v("model"),
          },
          autonomy: v("mode") as Spec["autonomy"],
          tools,
          budget: {
            turnsPerDay: n("turns"),
            microsPerDay: Math.round(n("cost") * 1e6),
            stepsPerTurn: n("steps"),
            toolCallsPerTurn: n("calls"),
          },
          reflect: fd.has("reflect"),
          ...(a?.triage ? { triage: a.triage } : {}),
          ...(a?.skills ? { skills: a.skills as Spec["skills"] } : {}),
        };
        save(
          a
            ? { op: "update", id: a.id, version: a.version, spec }
            : { op: "create", key, spec },
        );
      }}
    >
      <label>
        Name
        <InputField
          required
          data-focus
          name="name"
          maxLength={80}
          defaultValue={a?.name}
          placeholder="Paper scout"
        />
      </label>
      <label>
        Instructions
        <TextControl
          name="instructions"
          required
          rows={3}
          maxLength={16384}
          defaultValue={a?.instructions}
          placeholder="Find new research on agent memory and keep the source links."
        />
      </label>
      <label>
        Start
        <ChoiceField
          aria-label="Start"
          value={wake}
          onValueChange={(nextValue) => set(nextValue)}
        >
          <option value="manual">On demand</option>
          <option value="hour">Every hour</option>
          <option value="four">Every 4 hours</option>
          <option value="daily">Daily</option>
          <option value="mention">When mentioned</option>
          {targets.length > 0 && (
            <optgroup label="When an agent finishes">
              {targets.map((t) => (
                <option key={t.id} value={t.urn}>
                  After {t.name}
                </option>
              ))}
            </optgroup>
          )}
          {free.map((t) => (
            <option key={t.type} value={t.type}>
              {t.name}
            </option>
          ))}
          <option value="event">On an event</option>
          <option value="quiet">After a period of silence</option>
          {existing && <option value={original}>{triggerName(w, all)}</option>}
        </ChoiceField>
      </label>
      {wake === "daily" && (
        <label>
          Time in UTC
          <InputField
            name="time"
            type="time"
            required
            defaultValue={
              times[1].padStart(2, "0") + ":" + times[0].padStart(2, "0")
            }
          />
        </label>
      )}
      {(wake === "event" || wake === "quiet") && (
        <label>
          Event type
          <InputField
            required
            name="event"
            defaultValue={
              w?.kind === "event" || w?.kind === "quiet"
                ? w.type
                : "com.admetos.drive.file.created"
            }
          />
        </label>
      )}
      {wake === "quiet" && (
        <label>
          Minutes of silence
          <InputField
            required
            name="minutes"
            type="number"
            min="1"
            max="43200"
            step="any"
            defaultValue={w?.kind === "quiet" ? w.afterSeconds / 60 : 60}
          />
        </label>
      )}
      {a?.wakes.slice(1).map((t, i) => (
        <small key={i}>Also starts · {triggerName(t, all)}</small>
      ))}
      <div className="pair">
        <label>
          Actions
          <ChoiceField name="mode" defaultValue={a?.autonomy || "propose"}>
            <option value="propose">Suggest only</option>
            <option value="act_with_approval">Use approval rules</option>
            <option value="act">Act within policy</option>
          </ChoiceField>
        </label>
        <label>
          Daily limit ($)
          <InputField
            type="number"
            min="0"
            max="500"
            step="0.000001"
            name="cost"
            defaultValue={b.microsPerDay / 1e6}
            required
          />
        </label>
      </div>
      <details open={advanced} onToggle={(e) => more(e.currentTarget.open)}>
        <summary>Model, tools and limits</summary>
        <label>
          Model
          <InputField
            name="model"
            defaultValue={a?.model.model || "openai/gpt-4.1-mini"}
          />
        </label>
        <label>
          Allowed tools
          <InputField
            name="tools"
            defaultValue={a?.tools.join(", ")}
            placeholder="drive_read, research_search"
          />
        </label>
        <div className="pair">
          {(
            [
              ["turns", "Runs per day", 2000, b.turnsPerDay],
              ["steps", "Steps per run", 32, b.stepsPerTurn],
              ["calls", "Tool calls per run", 25, b.toolCallsPerTurn],
            ] as const
          ).map(([key, label, max, value]) => (
            <label key={key}>
              {label}
              <InputField
                name={key}
                type="number"
                min={key === "calls" ? 0 : 1}
                max={max}
                required
                defaultValue={value}
              />
            </label>
          ))}
        </div>
        <CheckField className="agent-review" name="reflect" defaultChecked={a?.reflect}
          label="Propose new skills for review" />
      </details>
      {err && <p role="alert">{err}</p>}
      <PanelAction tone="primary" disabled={busy}>
        {a ? "Save changes" : "Save draft"}
      </PanelAction>
    </form>
  );
}
