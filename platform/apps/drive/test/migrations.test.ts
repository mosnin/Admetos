import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { migrate, migrationFiles } from "./d1.js";

const columns = (raw: DatabaseSync, table: string) => (raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

describe("migrations", () => {
  it("apply from empty in order", () => {
    const files = migrationFiles();
    expect(files).toEqual(["0001_init.sql", "0002_dedupe.sql", "0003_previews.sql", "0004_bulk_plans.sql", "0005_file_requests.sql", "0006_team_spaces.sql", "0007_copies_and_zips.sql", "0008_activity_links_memory.sql", "0009_files.sql", "0010_trash.sql", "0011_files_consistency.sql", "0012_transfer_recovery.sql", "0013_files_display.sql", "0014_folder_view_links.sql", "0015_retained_versions.sql", "0016_commenter.sql", "0017_search.sql", "0018_quarantine.sql", "0019_organize.sql", "0020_invitations.sql", "0021_review_receipts.sql", "0022_team_grants.sql", "0023_sharing_boundaries.sql", "0024_app_access.sql", "0025_drafts.sql", "0026_reader.sql", "0027_renditions.sql", "0028_storage_history.sql", "0029_revision_reviews.sql", "0030_suggested_edits.sql", "0031_recovery.sql", "0032_archive_parts.sql", "0033_seen_versions.sql", "0034_exposure.sql", "0035_handoff.sql", "0036_delivery_epoch.sql", "0037_delivery.sql", "0038_covers.sql", "0039_contacts.sql", "0040_digest.sql", "0041_records.sql", "0042_review_classification.sql", "0043_library_roles.sql", "0044_space_budgets.sql", "0045_upload_holds.sql", "0046_large_libraries.sql", "0047_search_locator.sql", "0048_product_actions.sql", "0049_selection_properties.sql", "0050_linked_items.sql", "0051_viewer_tools.sql", "0052_meeting_folders.sql", "0053_file_origins.sql", "0054_optional_plays.sql", "0055_session_exports.sql", "0056_folder_sync.sql", "0057_sync_publication.sql", "0058_account_copies.sql", "0059_preservation.sql", "0060_encrypted_files.sql", "0061_selection.sql", "0062_desktop.sql", "0063_desktop_lifetime.sql", "0064_settlement.sql", "0065_app_receipts.sql", "0066_checkout.sql", "0067_drop_review.sql", "0068_empty_trash.sql", "0069_cleanup_pages.sql", "0070_team_move.sql", "0071_text_sections.sql", "0072_invalidate_search.sql", "0073_search_retry.sql", "0074_search_locations.sql", "0075_text_recognition.sql", "0076_folder_shortcuts.sql", "0077_invitation_spam.sql", "0078_request_receipts.sql", "0079_upload_start.sql", "0080_capacity_requests.sql", "0081_visitor_codes.sql", "0082_visitor_throttle.sql", "0083_label_checks.sql", "0084_office_cells.sql", "0085_caption_stamp.sql", "0086_cited_saves.sql", "0087_folder_transfers.sql", "0088_version_review.sql", "0089_download_parts.sql", "0090_cleanup_retry.sql", "0091_multipart_cleanup.sql", "0092_recovery_age.sql"]);
    const raw = new DatabaseSync(":memory:");
    migrate(raw, files);
    const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'file_text_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(["audit_log", "bulk_plan", "bulk_plan_item", "departed", "file", "file_access_request", "file_assignment", "file_block", "file_cleanup", "file_collection", "file_deletion", "file_details", "file_guest_note", "file_invitation", "file_preference", "file_reference", "file_text", "file_version", "files_account_copy", "files_anchor", "files_app_event", "files_app_grant", "files_app_receipt", "files_approval", "files_archive_part", "files_capacity_request", "files_classification_review", "files_content_lock", "files_data_rule", "files_delivery", "files_desktop", "files_desktop_policy", "files_device_policy", "files_digest", "files_display", "files_download_parts", "files_draft", "files_draft_stage", "files_exception", "files_exit_review", "files_folder_shortcut", "files_handoff", "files_hold", "files_hold_archive", "files_hold_export", "files_hold_grant", "files_hold_item", "files_hold_prune", "files_intake", "files_label", "files_label_check", "files_label_watch", "files_linked_item", "files_multipart_cleanup", "files_notice", "files_personal", "files_play", "files_play_setting", "files_policy", "files_position", "files_product_result", "files_project", "files_project_ref", "files_receipt", "files_recipient", "files_recognition", "files_record", "files_rendition", "files_rewind", "files_rewind_item", "files_search_locator", "files_search_piece", "files_search_tail", "files_selection", "files_selection_page", "files_session_grant", "files_share_lock", "files_space_object", "files_space_usage", "files_suggestion", "files_sync_pair", "files_sync_point", "files_team_move", "files_template_start", "files_text_map", "files_throttle", "files_track", "files_trash_job", "files_trash_pick", "files_tree_batch", "files_tree_slot", "files_visitor", "files_vote", "folder", "idempotency", "member_mark", "memory_file", "org_usage", "outbox", "preview", "received_event", "share", "storage_day", "team", "team_member", "upload", "upload_part", "zip_ticket"].sort());
  });

  it("keep the audit log append-only", () => {
    const raw = new DatabaseSync(":memory:");
    migrate(raw, migrationFiles());
    raw.prepare("INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail) VALUES ('aud_1', 1, 'org_a', 'user', 'usr_a', 'x', 't', '{}')").run();
    expect(() => raw.prepare("UPDATE audit_log SET action = 'y'").run()).toThrow();
    expect(() => raw.prepare("DELETE FROM audit_log").run()).toThrow();
  });

  it("store link and upload credentials only as digests", () => {
    const raw = new DatabaseSync(":memory:");
    migrate(raw, migrationFiles());
    expect(columns(raw, "share")).toContain("link_hash");
    expect(columns(raw, "upload")).toContain("token_hash");
    for (const t of ["share", "upload"]) for (const c of columns(raw, t)) expect(c).not.toMatch(/^(token|link|secret)$/);
  });

  it("keep every row when file requests rebuild their tables, with foreign keys and the append-only log intact", () => {
    const raw = new DatabaseSync(":memory:");
    const files = migrationFiles();
    migrate(raw, files.filter((f) => f < "0005"));
    raw.exec("PRAGMA foreign_keys = ON");
    raw.prepare("INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at) VALUES ('fol_1', 'org_a', 'workspace', '', NULL, 'F', 'user', 'usr_a', 1)").run();
    raw.prepare("INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at) VALUES ('shr_1', 'org_a', 'folder', 'fol_1', 'person', 'usr_b', 'viewer', NULL, NULL, 'user', 'usr_a', 1)").run();
    raw.prepare("INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail) VALUES ('aud_1', 1, 'org_a', 'user', 'usr_a', 'x', 't', '{}')").run();
    migrate(raw, ["0005_file_requests.sql"]);
    expect(raw.prepare("SELECT id, role, used_files FROM share").all()).toEqual([{ id: "shr_1", role: "viewer", used_files: 0 }]);
    expect(raw.prepare("SELECT count(*) AS n FROM audit_log").get()).toEqual({ n: 1 });
    expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(() => raw.prepare("DELETE FROM audit_log").run()).toThrow();
    // A file request is only ever a link on a folder, with an end and caps it cannot pass.
    const insert = (target: string, extra: string) => () => raw.prepare(`INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at, maker_role, max_files, max_bytes, used_files) VALUES ('shr_2', 'org_a', ${target}, 'link', '', 'upload', 'h', 9, 'user', 'usr_a', 1, 'member', 1, 1, ${extra})`).run();
    expect(insert("'file', 'fil_1'", "0")).toThrow();
    expect(insert("'folder', 'fol_1'", "2")).toThrow();
    expect(insert("'folder', 'fol_1'", "1")).not.toThrow();
  });

  it("keep every row when team spaces rebuild their tables, and take a team space only under a team's id", () => {
    const raw = new DatabaseSync(":memory:");
    const files = migrationFiles();
    migrate(raw, files.filter((f) => f < "0006"));
    raw.exec("PRAGMA foreign_keys = ON");
    raw.prepare("INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at) VALUES ('fld_1', 'org_a', 'workspace', '', NULL, 'F', 'user', 'usr_a', 1)").run();
    raw.prepare("INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at) VALUES ('fld_2', 'org_a', 'private', 'usr_a', NULL, 'G', 'user', 'usr_a', 1)").run();
    raw.prepare("INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, created_by_type, created_by, created_at, updated_at, thumbnail, revision) VALUES ('fil_1', 'org_a', 'workspace', '', 'fld_1', 'a.txt', 1, 'ver_1', 'text/plain', 1, 'x', 'clean', 'link', 'shr_1', 1, 2, 1, 4)").run();
    raw.prepare("INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at) VALUES ('ver_1', 'fil_1', 'org_a', 1, 'k', 1, 1, 'x', 'text/plain', 'clean', 'user', 'usr_a', 1)").run();
    raw.prepare("INSERT INTO upload (id, org_id, token_hash, space_kind, space_ref, folder_id, name, bytes, parts, file_id, version_id, object_key, status, by_type, by_id, created_at, expires_at) VALUES ('upl_1', 'org_a', 'h', 'workspace', '', 'fld_1', 'b.txt', 1, 1, 'fil_2', 'ver_2', 'k2', 'open', 'user', 'usr_a', 1, 9)").run();
    raw.prepare("INSERT INTO upload_part (upload_id, n, bytes, etag, sha256) VALUES ('upl_1', 1, 1, 'e', 's')").run();
    raw.prepare("INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail) VALUES ('aud_1', 1, 'org_a', 'user', 'usr_a', 'x', 't', '{}')").run();
    migrate(raw, ["0006_team_spaces.sql"]);
    expect(raw.prepare("SELECT id, space_kind, space_ref FROM folder ORDER BY id").all()).toEqual([
      { id: "fld_1", space_kind: "workspace", space_ref: "" },
      { id: "fld_2", space_kind: "private", space_ref: "usr_a" },
    ]);
    expect(raw.prepare("SELECT id, folder_id, created_by_type, thumbnail, revision FROM file").all()).toEqual([{ id: "fil_1", folder_id: "fld_1", created_by_type: "link", thumbnail: 1, revision: 4 }]);
    expect(raw.prepare("SELECT id, status FROM upload").all()).toEqual([{ id: "upl_1", status: "open" }]);
    expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(raw.prepare("SELECT count(*) AS n FROM audit_log").get()).toEqual({ n: 1 });
    // A team space names its team by id; nothing else is a team.
    const folderIn = (ref: string) => () => raw.prepare(`INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at) VALUES ('fld_${ref}', 'org_a', 'team', '${ref}', NULL, 'T', 'user', 'usr_a', 1)`).run();
    expect(folderIn("usr_a")).toThrow();
    expect(folderIn("tem_0123456789abcdefghijklmnop")).not.toThrow();
    expect(() => raw.prepare("INSERT INTO team (org_id, team_id) VALUES ('org_a', 'usr_a')").run()).toThrow();
  });

  it("keep every bulk plan when copies widen its operations", () => {
    const raw = new DatabaseSync(":memory:");
    migrate(raw, migrationFiles().filter((f) => f < "0007"));
    raw.prepare("INSERT INTO bulk_plan (id, org_id, actor, op, items, count, digest, created_at, expires_at) VALUES ('bpl_1', 'org_a', 'user:usr_a', 'trash', '[]', 0, 'd', 1, 2)").run();
    expect(() => raw.prepare("INSERT INTO bulk_plan (id, org_id, actor, op, items, count, digest, created_at, expires_at) VALUES ('bpl_2', 'org_a', 'user:usr_a', 'copy', '[]', 0, 'd', 1, 2)").run()).toThrow();
    migrate(raw, ["0007_copies_and_zips.sql"]);
    expect(raw.prepare("SELECT id, op FROM bulk_plan").all()).toEqual([{ id: "bpl_1", op: "trash" }]);
    raw.prepare("INSERT INTO bulk_plan (id, org_id, actor, op, items, count, digest, created_at, expires_at) VALUES ('bpl_2', 'org_a', 'user:usr_a', 'copy', '[]', 0, 'd', 1, 2)").run();
    expect(() => raw.prepare("INSERT INTO bulk_plan (id, org_id, actor, op, items, count, digest, created_at, expires_at) VALUES ('bpl_3', 'org_a', 'user:usr_a', 'zap', '[]', 0, 'd', 1, 2)").run()).toThrow();
  });
});
