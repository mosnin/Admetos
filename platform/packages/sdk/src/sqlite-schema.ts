// Only these static database names may enter SQL text. Shared by both adapters and the local mover.
export type DatabaseName = "main" | "adm_left" | "adm_right" | "adm_parent" | "adm_target";

export function storageSchema(database?: DatabaseName) {
  const prefix = database ? database + "." : "";
  return [
    "CREATE TABLE IF NOT EXISTS " + prefix + "admetos_sdk_v1 (k TEXT PRIMARY KEY, v TEXT NOT NULL, queue TEXT, at INTEGER) WITHOUT ROWID",
    "CREATE INDEX IF NOT EXISTS " + prefix + "admetos_sdk_due_v1 ON admetos_sdk_v1(queue, at, k) WHERE queue IS NOT NULL",
  ];
}
