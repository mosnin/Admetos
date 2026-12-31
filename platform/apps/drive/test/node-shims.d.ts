// Minimal typings for the Node built-ins the tests use (no @types/node in this package).
declare module "node:sqlite" {
  type Value = string | number | bigint | null | Uint8Array;
  interface StatementSync {
    columns(): unknown[];
    run(...params: Value[]): { changes: number | bigint; lastInsertRowid: number | bigint };
    get(...params: Value[]): Record<string, unknown> | undefined;
    all(...params: Value[]): Record<string, unknown>[];
  }
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
  }
}
declare module "node:fs" {
  export function existsSync(path: URL | string): boolean;
  export function readFileSync(path: URL | string, encoding: "utf8"): string;
  export function readdirSync(path: URL | string, options?: { recursive: boolean; encoding?: "utf8" }): string[];
}
