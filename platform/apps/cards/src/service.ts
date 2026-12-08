import type { CardOwner, CardsVaultService, VaultResult } from "@admetos/contracts";
import { ProviderRefused } from "./provider.js";
import { applyAccountsEvent, createGrant, removeCard, renameCard, revokeGrant, startEnrollment, syncEnrollments, viewOwner, VaultError, type Vault } from "./vault.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("cards");

/**
 * What Accounts calls over the service binding (index.ts `CardVault`).
 * Accounts has already checked the person and what they may do with the
 * owner; a refusal comes back as a result the page shows, never a throw.
 */
export function vaultService(v: Vault): CardsVaultService {
  async function result<T>(work: () => Promise<T>): Promise<VaultResult<T>> {
    try {
      return { ok: true, value: await work() };
    } catch (err) {
      if (err instanceof VaultError) return { ok: false, code: err.code, message: err.message };
      if (err instanceof ProviderRefused) {
        log.warn("the card provider refused", { code: err.code });
        return { ok: false, code: "provider_refused", message: "The card provider refused. Try again later." };
      }
      log.error("vault call failed", errorFields(err));
      return { ok: false, code: "unavailable", message: "Cards are unavailable right now. Try again." };
    }
  }
  const person = (by: string) => ({ type: "person" as const, id: by });
  return {
    async view(owner: CardOwner) {
      // A page the person just came back from has its card added before it is shown.
      await syncEnrollments(v, owner);
      return viewOwner(v, owner);
    },
    startEnrollment: (owner, orgId, by) => result(() => startEnrollment(v, owner, orgId, person(by))),
    renameCard: (owner, cardId, nickname, orgId, by) => result(async () => (await renameCard(v, owner, cardId, nickname, orgId, person(by)), null)),
    removeCard: (owner, cardId, orgId, by) => result(async () => (await removeCard(v, owner, cardId, orgId, person(by)), null)),
    grant: (owner, input, by) => result(() => createGrant(v, owner, input, person(by))),
    revokeGrant: (owner, grantId, by) => result(async () => (await revokeGrant(v, owner, grantId, person(by)), null)),
    async accountsEvent(envelope) {
      return { applied: await applyAccountsEvent(v, envelope) };
    },
  };
}
