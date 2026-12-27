-- ADR 0108. Maintain the key's display timestamp from the append-only
-- success record, in the same write transaction. No access decision can
-- depend on lastUsedAt. Ignore other actions, failures and old timestamps.
create trigger "mcpAccessKey_last_use" after insert on "auditLog"
when new.action = 'mcp_key.used' and new.outcome = 'success'
  and new."actorType" = 'user' and new."actorId" = new."userId" begin
  update "mcpAccessKey" set "lastUsedAt" = new.at
    where id = new.target and "organizationId" = new."organizationId" and "userId" = new."userId"
      and ("lastUsedAt" is null or "lastUsedAt" < new.at);
end;
