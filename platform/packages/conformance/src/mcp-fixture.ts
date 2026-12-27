/** Wall-clock limit per isolated scenario, including its factory. A
 * callback can be uncooperative. Aborting stops our next step, so never
 * couple a local fixture to an external system or production credentials. */
export class FixtureDeadline extends Error {}

export async function withinFixture<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new FixtureDeadline()); }, ms);
    });
    return await Promise.race([deadline, run(controller.signal)]);
  } catch (err) {
    if (controller.signal.aborted) throw new FixtureDeadline();
    throw err;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
