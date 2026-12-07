import type { DBAdapter } from "better-auth";

type Store = Pick<DBAdapter, "findOne" | "create" | "update" | "delete">;

interface Row {
  id: string;
  value: string;
  expiresAt: Date | string;
}

/**
 * A fixed-window counter in the verification table, so it holds across Worker
 * isolates without another binding. Returns false once `max` actions have been
 * taken under `key` within the window. Not strictly atomic: two concurrent
 * requests can both pass the last slot, which is acceptable for its uses
 * (email resends and code guesses), not for anything that counts money.
 */
export async function allow(db: Store, key: string, max: number, windowSeconds: number): Promise<boolean> {
  const identifier = `throttle:${key}`;
  const now = new Date();
  const row = await db.findOne<Row>({ model: "verification", where: [{ field: "identifier", value: identifier }] });
  if (!row || new Date(row.expiresAt) <= now) {
    if (row) await db.delete({ model: "verification", where: [{ field: "id", value: row.id }] });
    await db.create({
      model: "verification",
      data: { identifier, value: "1", expiresAt: new Date(now.getTime() + windowSeconds * 1000), createdAt: now, updatedAt: now },
    });
    return true;
  }
  const count = Number(row.value) || 0;
  if (count >= max) return false;
  await db.update({ model: "verification", where: [{ field: "id", value: row.id }], update: { value: String(count + 1), updatedAt: now } });
  return true;
}
