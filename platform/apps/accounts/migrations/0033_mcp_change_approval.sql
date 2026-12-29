-- ADR 0185. Use this view in the writer and again at live issuance.
-- A verified workspace membership is required at both points. One row
-- per membership so the caller can refuse ambiguous identities.
create view "mcpApprovalMember" as
  select m.id, m."userId", m.role, m."organizationId",
    exists (select 1 from json_each('[' || replace(json_quote(m.role), ',', '","') || ']') r
      where trim(r.value) in ('owner','admin')) as privileged,
    exists (select 1 from json_each('[' || replace(json_quote(m.role), ',', '","') || ']') r
      where trim(r.value) in ('owner','admin','member')) as eligible
  from member m join "user" u on u.id=m."userId" where u."emailVerified"=1;

drop trigger "mcpBoundary_created";
drop trigger "mcpBoundary_changed";

create trigger "mcpBoundary_created" after insert on "mcpBoundary" begin
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'),
        'changeApproval', json_extract(new.boundary,'$.changeApproval'),
        'changeReview', json_extract(new.boundary,'$.requireChangeReview'),
        'safety', json_extract(new.boundary,'$.safety'),
        'receipt', case when json_extract(new.receipt,'$.revision') = new.revision then json_extract(new.receipt,'$.digest') end)));
  select case when (json_type(new.boundary,'$.changeApproval') is not null
    or json_type(new.boundary,'$.requireChangeReview') is not null
    or json_type(new.boundary,'$.safety') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;

create trigger "mcpBoundary_changed" after update on "mcpBoundary" begin
  insert into "auditLog" ("id", "at", "organizationId", "userId", "actorType", "actorId", "action", "target", "outcome", "traceId", "detail")
  values ('aud_' || lower(hex(randomblob(12))), new.updatedAt, new.organizationId, new.updatedBy, 'user', new.updatedBy, 'mcp_permissions.changed',
    new.kind, 'success', new.traceId, json_patch(json_object('revision', new.revision, 'mode', json_extract(new.boundary, '$.mode'),
      'requireSelection', coalesce(json_extract(new.boundary, '$.requireSelection'), 0), 'previous', json_extract(old.boundary, '$.mode'),
      'previousRequireSelection', coalesce(json_extract(old.boundary, '$.requireSelection'), 0)),
      json_object('expiresAt', json_extract(new.boundary, '$.expiresAt'),
        'changeApproval', json_extract(new.boundary,'$.changeApproval'),
        'changeReview', json_extract(new.boundary,'$.requireChangeReview'),
        'safety', json_extract(new.boundary,'$.safety'),
        'previousChangeApproval', json_extract(old.boundary,'$.changeApproval'),
        'previousChangeReview', json_extract(old.boundary,'$.requireChangeReview'), 'previousSafety', json_extract(old.boundary,'$.safety'),
        'previousExpiresAt', json_extract(old.boundary, '$.expiresAt'),
        'receipt', case when new.receipt is not old.receipt and json_extract(new.receipt,'$.revision') = new.revision
          then json_extract(new.receipt,'$.digest') end,
        'previousReceipt', case when json_extract(old.receipt,'$.revision') = old.revision then json_extract(old.receipt,'$.digest') end)));
  select case when (json_type(new.boundary,'$.changeApproval') is not null
    or json_type(new.boundary,'$.requireChangeReview') is not null
    or json_type(new.boundary,'$.safety') is not null or json_type(old.boundary,'$.safety') is not null
    or json_type(old.boundary,'$.changeApproval') is not null
    or json_type(old.boundary,'$.requireChangeReview') is not null) and changes() <> 1
    then raise(abort, 'missing safety audit') end;
end;
