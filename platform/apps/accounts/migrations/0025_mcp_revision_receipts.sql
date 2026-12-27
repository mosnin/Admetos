-- ADR 0117. A receipt names exactly one revision. Older writers can still
-- save a restriction. Do not attribute a leftover receipt to their edit.
alter table "mcpBoundary" add column "receipt" text check (
  "receipt" is null or (
    length(cast("receipt" as blob)) <= 192 and json_valid("receipt")
    and json_type("receipt",'$.revision') is 'integer'
    and json_type("receipt",'$.nonce') is 'text' and length(json_extract("receipt",'$.nonce')) = 36
    and json_type("receipt",'$.digest') is 'text' and length(json_extract("receipt",'$.digest')) = 71
    and substr(json_extract("receipt",'$.digest'),1,7) = 'sha256:'
    and substr(json_extract("receipt",'$.digest'),8) not glob '*[^0-9a-f]*'
  )
);

-- MCP settings are rare compared with sign-ins or key use. Page them
-- directly in sequence order, including in personal workspaces.
create index "auditLog_mcp_settings" on "auditLog" ("organizationId", "seq" desc)
  where "action" in ('mcp_permissions.changed', 'mcp_clients.changed');

-- As in 0018, the write and the audit record must succeed together.
-- Only a salted digest can enter the audit log. Never copy the nonce,
-- tool selection, scopes, selectors or client registration pins.
drop trigger "mcpBoundary_created";
drop trigger "mcpBoundary_changed";

create trigger "mcpBoundary_created" after insert on "mcpBoundary" begin
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'),
        'receipt', case when json_extract(new.receipt,'$.revision') = new.revision then json_extract(new.receipt,'$.digest') end)));
end;

create trigger "mcpBoundary_changed" after update on "mcpBoundary" begin
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0), 'previous', json_extract(old.boundary, '$.mode'),
      'previousRequireSelection', coalesce(json_extract(old.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'), 'previousExpiresAt', json_extract(old.boundary, '$.expiresAt'),
        'receipt', case when new.receipt is not old.receipt and json_extract(new.receipt,'$.revision') = new.revision
          then json_extract(new.receipt,'$.digest') end,
        'previousReceipt', case when json_extract(old.receipt,'$.revision') = old.revision then json_extract(old.receipt,'$.digest') end)));
end;
