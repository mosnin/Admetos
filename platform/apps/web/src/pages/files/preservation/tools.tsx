import { createContext, useContext, type ReactNode } from "react";
import type { HoldCase, HoldTerm } from "@admetos/contracts";
import type { Member } from "../../../client/types";
import { Button, Select } from "../../../components/ui";
export type Scope = {
  actor: { workspace: string; person: string };
  owner: boolean;
  people: Member[];
  busy: boolean;
  name: (id: string) => string;
  run: (work: () => Promise<void>) => void;
  updated: (hold: HoldCase, note: string) => void;
};
export const Context = createContext<Scope | null>(null);
export const useCases = () => useContext(Context)!;
export const stamp = (d: string) => new Date(d).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const closed = (h: HoldCase) => !!h.closed || Date.parse(h.until) <= Date.now();
export function Term({ days, change }: { days: HoldTerm; change: (v: HoldTerm) => void }) {
  return (
    <label>
      Hold for
      <Select value={days} onValueChange={(nextValue) => change(Number(nextValue) as HoldTerm)}>
        {[30, 90, 365].map((n) => (
          <option value={n} key={n}>
            {n} days
          </option>
        ))}
      </Select>
    </label>
  );
}
export function Pages({
  skip,
  more,
  limit,
  go,
  children,
}: {
  skip: number;
  more: boolean;
  limit: number;
  go: (n: number) => void;
  children?: ReactNode;
}) {
  const { busy } = useCases();
  return (
    <div className="files-case-bar">
      {children}
      <div className="files-case-row">
        {(skip > 0 || more) && (
          <>
            <Button disabled={busy || !skip} onClick={() => go(Math.max(0, skip - limit))}>
              Previous
            </Button>
            <Button disabled={busy || !more} onClick={() => go(skip + limit)}>
              Next
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
