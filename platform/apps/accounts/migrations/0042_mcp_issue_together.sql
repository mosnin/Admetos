-- ADR 0223. Keep the optional group rule inside the original
-- immutable, reviewed input commitment. No existing approval changes.
drop trigger "mcpReadApproval_tickets";
create trigger "mcpReadApproval_tickets" before insert on "mcpReadApproval"
when new.tickets is not null begin
  -- Limit stored data to the closed commitment format, even if a later
  -- application writer supplies an additional field.
  select case when json_type(new.tickets) is not 'object'
      or (select count(*) from json_each(new.tickets))<>3
      or json_extract(new.tickets,'$.v') is not 1
      or json_type(new.tickets,'$.readListDigest') is not 'text'
      or length(json_extract(new.tickets,'$.readListDigest'))<>71
      or substr(json_extract(new.tickets,'$.readListDigest'),1,7)<>'sha256:'
      or substr(json_extract(new.tickets,'$.readListDigest'),8) glob '*[^0-9a-f]*'
      or json_type(new.tickets,'$.inputs') is not 'object'
      or (select count(*) from json_each(new.tickets,'$.inputs'))<>
        case when json_type(new.tickets,'$.inputs.issueTogether') is null then 3 else 4 end
      or (json_type(new.tickets,'$.inputs.issueTogether') is not null and (
        json_type(new.tickets,'$.inputs.issueTogether') is not 'true'
        or json_array_length(new.tickets,'$.inputs.hashes') not between 2 and 3))
      or json_extract(new.tickets,'$.inputs.v') is not 1
      or json_type(new.tickets,'$.inputs.nonce') is not 'text'
      or length(json_extract(new.tickets,'$.inputs.nonce'))<>36
      or json_extract(new.tickets,'$.inputs.nonce') not glob '????????-????-4???-[89ab]???-????????????'
      or length(replace(json_extract(new.tickets,'$.inputs.nonce'),'-',''))<>32
      or replace(json_extract(new.tickets,'$.inputs.nonce'),'-','') glob '*[^0-9a-f]*'
      or json_type(new.receipt,'$.nonce') is not 'text'
      or json_extract(new.receipt,'$.nonce')=json_extract(new.tickets,'$.inputs.nonce')
      or new."at"<=0 or json_extract(new.boundary,'$.expiresAt')*1000-new."at" not between 1 and 2592000000
      or json_type(new.tickets,'$.inputs.hashes') is not 'array'
      or json_array_length(new.tickets,'$.inputs.hashes') not between 1 and 12
      or json_array_length(new.tickets,'$.inputs.hashes') is not
        (select sum(json_array_length(value,'$.tools')) from json_each(new.boundary,'$.apps'))
      or json_array_length(new.tickets,'$.inputs.hashes') is not
        (select count(distinct value) from json_each(new.tickets,'$.inputs.hashes')
          where type='text' and length(value)=71 and substr(value,1,7)='sha256:'
            and substr(value,8) not glob '*[^0-9a-f]*')
    then raise(abort,'Invalid OAuth ticket approval') end;
end;

-- 0038 already locks the slot table and prevents policy edits.
create trigger "mcpBoundary_issue_together" before insert on "mcpBoundary"
when json_type(new.boundary,'$.fixedReadInputs.issueTogether') is not null and (
  new.kind is not 'key' or json_type(new.boundary,'$.oncePerTool') is not 'true'
  or json_type(new.boundary,'$.fixedReadInputs.issueTogether') is not 'true'
  or json_type(new.boundary,'$.fixedReadInputs.hashes') is not 'array'
  or json_array_length(new.boundary,'$.fixedReadInputs.hashes') not between 2 and 3
)
begin
  select raise(abort,'Invalid required ticket group');
end;
