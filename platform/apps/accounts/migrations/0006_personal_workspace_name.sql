-- "Workspace" is the product word for an org (ADR 0015). Personal workspaces made before it were
-- named "<Name>'s space" (or "Personal space" before a name was given); new ones are
-- "<Name>'s workspace" (src/org.ts). Names someone has changed since are left alone.

update "organization" set "name" = substr("name", 1, length("name") - length(' space')) || ' workspace'
where "metadata" = '{"personal":true}' and "name" like '%''s space';

update "organization" set "name" = 'Personal workspace'
where "metadata" = '{"personal":true}' and "name" = 'Personal space';
