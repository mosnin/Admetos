// Stands in for the Workers runtime's `cloudflare:workers` module so the Worker's routes run under vitest.
// Only the Durable Object base class is imported; the vault the tests hand the Worker is an in-memory Vault.
export class DurableObject<Env = unknown> {
  constructor(
    readonly ctx: unknown,
    readonly env: Env,
  ) {}
}
