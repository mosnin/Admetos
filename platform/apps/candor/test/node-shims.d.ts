// Minimal typings for the Node built-ins the tests use (no @types/node in this package).
declare module "node:sqlite" {
  type Value = string | number | bigint | null | Uint8Array;
  interface StatementSync {
    run(...params: Value[]): { changes: number | bigint; lastInsertRowid: number | bigint };
    get(...params: Value[]): Record<string, unknown> | undefined;
    all(...params: Value[]): Record<string, unknown>[];
  }
  export class DatabaseSync {
    constructor(path: string);
    close(): void;
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
  }
}
declare module "node:fs" {
  export function readFileSync(path: URL | string, encoding: "utf8"): string;
  export function readdirSync(path: URL | string): string[];
  export function statSync(path: URL | string): { isDirectory(): boolean };
  export function existsSync(path: URL | string): boolean;
  export function realpathSync(path: string): string;
  export function writeFileSync(path: string, data: string): void;
  export function mkdtempSync(prefix: string): string;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
}
declare module "node:path" {
  export function join(...parts: string[]): string;
  export function dirname(path: string): string;
}
declare module "node:os" {
  export function tmpdir(): string;
}
declare module "node:child_process" {
  export function spawnSync(command: string, args: string[], options?: { encoding: "utf8"; cwd?: string }): { status: number | null; stdout: string; stderr: string };
}
declare module "node:url" {
  export function fileURLToPath(url: URL | string): string;
}
