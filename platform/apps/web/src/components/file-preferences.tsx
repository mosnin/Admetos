import { createContext, useContext, useMemo } from "react";
import type { FilesDisplay, FilesSettings, FilesProfile } from "@admetos/contracts";

// Only the user's presentation choices live for the lifetime of this
// signed-in shell. Never retain a profile, collection or folder response.
// Save in order even if navigation unmounts Files between two changes.
export class ViewChoice<Value, Response = Value> {
  private pending = Promise.resolve();
  private request = 0;
  current?: Value;
  constructor(private pick: (data: Response) => Value) {}

  async load(get: () => Promise<Response>) {
    const request = ++this.request;
    await this.pending;
    const data = await get();
    if (request === this.request) this.current = this.pick(data);
    return data;
  }

  save(send: () => Promise<Response>) {
    this.request++;
    const result = this.pending.then(async () => {
      const data = await send();
      this.current = this.pick(data);
      return data;
    });
    // A failed write still rejects for its caller. Let later writes run.
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export function createViewChoices() {
  return {
    layout: new ViewChoice<FilesDisplay>(({ layout, sort, ascending }) => ({ layout, sort, ascending })),
    settings: new ViewChoice<FilesSettings, FilesProfile>(({ settings }) => {
      const { density, start, rail, suggestions, appearance } = settings;
      return {
        density,
        start,
        rail,
        suggestions,
        ...(appearance
          ? { appearance: { columns: [...appearance.columns], mixed: appearance.mixed, iconsOnly: appearance.iconsOnly } }
          : {}),
      };
    }),
  };
}

export const FilesViewChoices = createContext<ReturnType<typeof createViewChoices> | null>(null);
export function useViewChoices() {
  const scope = useContext(FilesViewChoices);
  return useMemo(() => scope ?? createViewChoices(), [scope]);
}
