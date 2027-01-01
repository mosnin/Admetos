import { InlineAction } from "../../components/actions";
import { useEffect, useState } from "react";
import { InputField, Select, inputCls } from "../../components/ui";
import { occurrence } from "./local-time";
import { localMinute, possibleTimes } from "./access-time";

// Recheck open permission forms when the deadline passes or the tab regains focus.
export function useDeadline(deadline?: number) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const update = () => tick(Date.now());
    const remaining = deadline !== undefined && deadline > now ? deadline - Date.now() : undefined;
    const timer = remaining !== undefined ? window.setTimeout(update, Math.min(2147483000, Math.max(0, remaining) + 10)) : undefined;
    window.addEventListener("focus", update);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", update);
    };
  }, [deadline, now]);
  return now;
}

export function useExpiry(initial: string | null = null) {
  const [date, setDate] = useState(initial ? localMinute(initial) : "");
  const [invalid, bad] = useState(false);
  const [choice, choose] = useState(initial ?? "");
  const values = possibleTimes(date, initial);
  const value = values.length === 1 ? values[0]! : values.includes(choice) ? choice : null;
  const now = useDeadline(value ? Date.parse(value) : undefined);
  const error =
    invalid || (date && !values.length)
      ? "Choose a valid local time. Check the date and clock change."
      : date && !value
        ? "Choose which occurrence of this time to use."
        : value && Date.parse(value) <= now
          ? "Choose a time in the future."
          : "";
  function reset(iso: string | null = null) {
    setDate(iso ? localMinute(iso) : "");
    choose(iso ?? "");
    bad(false);
  }
  function change(input: HTMLInputElement) {
    setDate(input.value);
    bad(input.validity.badInput || input.validity.stepMismatch);
    choose("");
  }
  return { date, error, values, value, reset, change, choose };
}

export function ExpiryField({
  state,
  label = "Grant expiry",
  original = null,
  required = false,
}: {
  state: ReturnType<typeof useExpiry>;
  label?: string;
  original?: string | null;
  required?: boolean;
}) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div className="files-expiration">
      <label>
        Expires{required ? "" : " (optional)"} · {zone}
        <InputField
          className={inputCls}
          type="datetime-local"
          required={required}
          aria-label={label}
          value={state.date}
          aria-invalid={!!state.error}
          onChange={(e) => state.change(e.currentTarget)}
        />
      </label>
      {state.values.length > 1 && (
        <label>
          That time occurs twice
          <Select
            aria-label="Time offset"
            value={state.value ?? ""}
            onValueChange={(nextValue) => state.choose(nextValue)}
          >
            <option value="">Choose a time</option>
            {state.values.map((v, index) => (
              <option value={v} key={v}>
                {occurrence(v, index)}
              </option>
            ))}
          </Select>
        </label>
      )}
      {state.date && !required && (
        <InlineAction type="button" className="files-link" onClick={() => state.reset()}>
          Clear expiration
        </InlineAction>
      )}
      {!required && !state.error && original && !state.value && <span role="status">Saving will remove the expiration.</span>}
      {state.error && <span role="alert">{state.error}</span>}
    </div>
  );
}
