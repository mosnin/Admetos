// The target evidence review hashes exact bytes. Complete the text-only
// node:fs overload in the shared Events test shim on CI installations.
declare module "node:fs" {
  export function readFileSync(path: URL | string): Uint8Array;
}
