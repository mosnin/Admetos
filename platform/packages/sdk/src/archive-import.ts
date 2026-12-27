/** Commit and observe one authorized import into a fresh, fenced SQLite root. */
import { createHash } from "node:crypto";
import { canonicalJson, OwnerBinding, Scope, type GrantRevision, type RecordArchive } from "@admetos/contracts";
import { checkWorkspace } from "@admetos/contracts/placement";
import { uuidv4 } from "zod";
import { freezeJson } from "./json.js";
import { lifecycle, type InstallationInput } from "./lifecycle.js";
import { count, requireJournal, requireUtf8 } from "./owner-db.js";
import { openOwner } from "./owners.js";
import { storeKey, type SQLiteConnection as DB } from "./storage.js";
import {
  ArchiveError, approved, consume, emit, recordCount, requireArchive, type Collection, type Review,
} from "./archive-wire.js";
import { cursor, reader } from "./archive-read.js";

/** Persist this association privately before import. Every field comes from the host, outside the file. */
export interface ArchiveImport {
  archive: RecordArchive;
  /** The original, empty root of a dedicated physical tree. Never reuse a root for another plan. */
  owner: OwnerBinding;
  /** A brand new workspace and a separately authorized installation from Accounts. */
  installation: InstallationInput;
}

function plan(defs: Collection, input: ArchiveImport, gate: Review) {
  const archive = approved(input.archive);
  const parsed = OwnerBinding.safeParse(input.owner);
  requireArchive(parsed.success, "destination");
  const owner = freezeJson(parsed.data);
  const { orgId, accountsId, scopes, expectedRevision } = input.installation;
  try { checkWorkspace(orgId); } catch { throw new ArchiveError("destination"); }
  requireArchive(!/[\ud800-\udfff]/u.test(orgId) && owner.prefix === "" &&
    owner.appId === defs.id && orgId !== archive.inventory.orgId &&
    expectedRevision === 0 && typeof accountsId === "string" && accountsId.length && accountsId.length <= 128 &&
    Array.isArray(scopes) && scopes.length && scopes.length <= 128 && new Set(scopes).size === scopes.length &&
    scopes.every(s => Scope.safeParse(s).success && defs.app.manifest.auth.scopes.includes(s)), "destination");
  const installation = freezeJson({ orgId, accountsId, scopes: [...scopes], expectedRevision });
  const n = recordCount(defs, archive.inventory);
  requireArchive(n <= gate.maxRecords && n <= Number.MAX_SAFE_INTEGER - 3 && archive.bytes <= gate.maxBytes, "limit");
  gate.permitted();
  return { archive, owner, installation, n };
}

function witness(archive: RecordArchive, owner: OwnerBinding, installation: InstallationInput, grant: GrantRevision) {
  // The file's logical rows can be identical for two snapshots. Remember exactly which one was installed.
  const decision = { protocol: "admetos.record.import.v1", archive, owner, installation, grant };
  return { importVersion: 1, digest: "sha256:" + createHash("sha256").update(canonicalJson(decision)).digest("hex") };
}

export function importOwner(defs: Collection, db: DB, input: ArchiveImport,
                            source: Iterable<Uint8Array>, gate: Review) {
  const { archive, owner, installation, n } = plan(defs, input, gate);
  const registry = lifecycle(defs.app);
  requireJournal(db, "main");
  requireUtf8(db);
  return openOwner(db, owner).transaction(tx => {
    // The active physical header is the only permitted pre-existing row.
    requireArchive(count(db, "main") === 1, "destination");
    const grant = registry.install(tx, installation);
    consume(defs, archive, source, gate, ({ subject }, stored) => {
      tx.put(storeKey("record", installation.orgId, subject, grant.installationId), stored);
    });
    tx.put(storeKey("record-import", defs.id, installation.orgId),
      canonicalJson(witness(archive, owner, installation, grant)));
    requireArchive(count(db, "main") === n + 3, "destination");
    gate.permitted();
    return freezeJson(grant);
  });
}

/** No retry and no activation here. Rebuild the exact data file from the original, still isolated destination. */
export function inspectImport(defs: Collection, db: DB, input: ArchiveImport, gate: Review) {
  const { archive, owner, installation, n } = plan(defs, input, gate);
  db.exec("BEGIN");
  try {
    const snapshot = reader(db, owner);
    const stored = count(db, "main");
    if (stored === 1) {
      gate.permitted();
      return null;
    }
    requireArchive(stored === n + 3, "destination");
    const { orgId, accountsId, scopes } = installation;
    const state = snapshot.installation(orgId);
    const { grant } = state;
    requireArchive(grant.revision === 1 && uuidv4().safeParse(grant.installationId).success &&
      canonicalJson(state) === canonicalJson({ accountsId, scopes, grant, status: "active", validFrom: 0 }), "destination");
    requireArchive(snapshot.witness(orgId).digest === witness(archive, owner, installation, grant).digest, "digest");
    const next = cursor(snapshot, orgId, grant, gate, { remaining: n });
    function* records() {
      // Only for comparison. The on-disk key must name the new workspace and lifetime.
      while (next.advance()) yield { ...next.row(true), orgId: archive.inventory.orgId };
    }
    emit(defs, archive.inventory, records(), gate, undefined, archive);
    return freezeJson(grant);
  } finally {
    db.exec("ROLLBACK");
  }
}
