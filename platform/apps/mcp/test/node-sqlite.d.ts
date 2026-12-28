// Node's built-in SQLite (22.13+), for the D1 stand-in in d1.ts. The Worker's types do not include it.
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    close(): void;
    prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[]; run(...params: unknown[]): unknown };
  }
}

declare module "*.sql?raw" {
  const sql: string;
  export default sql;
}
