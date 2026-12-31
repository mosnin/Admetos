import { DriveError, type Drive } from "./context.js";
import type { Person } from "./identity.js";

export async function throttle(d: Drive, p: Person, op: string, max: number) {
  const r = await d.db
    .prepare(
      `INSERT INTO files_throttle(user_id,operation,window,uses) VALUES(?,?,?,1)
  ON CONFLICT(user_id,operation) DO UPDATE SET window=excluded.window,uses=CASE WHEN files_throttle.window<>excluded.window THEN 1 ELSE files_throttle.uses+1 END
  RETURNING uses`,
    )
    .bind(p.userId, op, Math.floor(d.now() / 3600000))
    .first<{ uses: number }>();
  if (!r || r.uses > max) throw new DriveError("rate_limited", "Try again in an hour");
}
